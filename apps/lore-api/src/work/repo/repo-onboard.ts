import type { Pool, PoolClient } from "pg";
import { enforceStationsEnrolFirst } from "./onboard-stations-ready.js";
import {
  decideOnboard,
  type OnboardBlock,
  type OnboardDecision,
  type OnboardState,
} from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { lockedOnboardState } from "./onboard-locked-state.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { selectList, fromRow } from "@re-cinq/lore-shared/lib/row.js";
import { REPO_COLUMNS, type Repo } from "@re-cinq/lore-shared/models/repo.js";
import {
  NOT_A_MIRROR_SQL,
  isMirrorSql,
} from "@re-cinq/lore-shared/project/settings/settings-sql.js";

import {
  getInstallationRepos,
  type InstallationRepo,
} from "./installation-repos.js";
import {
  floorStartFor,
  type FloorOnboarding,
  type FloorStart,
} from "./onboard-on-floor.js";
import { resolvedGithubIdentity } from "./github-repo-identity.js";
import type { RepoRow } from "./repo-row-upsert.js";
import { queueLocked, type QueuedOnboarding } from "./onboard-queued-write.js";
import type { RepoIdentityOf } from "../tokens/repo-ci-token.js";
import { ensuredWebhook } from "./ingest-access.js";
import type { EnsureLoreWebhookResult } from "../webhook/webhook-ensure.js";

// ── Database queries ────────────────────────────────────────────────

/** A `lore.repos` row plus the pipeline counts the repo list renders beside it. */
export interface RepoWithCounts extends Repo {
  taskCount: number;
  activeAgents: number;
}

/** Returns all repos from lore.repos. */
export async function getOnboardedRepos(pool: Pool): Promise<Repo[]> {
  const { rows } = await pool.query<Record<string, unknown>>(
    `SELECT ${selectList(REPO_COLUMNS)} FROM lore.repos ORDER BY onboarded_at DESC`,
  );

  return rows.map((row) => fromRow<Repo>(REPO_COLUMNS, row));
}

const TASK_COUNTS_SQL = `SELECT target_repo, COUNT(*) AS task_count,
        COUNT(DISTINCT agent_id) FILTER (WHERE status = 'running') AS active_agents
 FROM pipeline.tasks GROUP BY target_repo`;

const REPOS_WITH_COUNTS_SQL = `SELECT ${selectList(REPO_COLUMNS, "r")},
        COALESCE(tc.task_count, 0)::int AS task_count,
        COALESCE(tc.active_agents, 0)::int AS active_agents
 FROM lore.repos r
 LEFT JOIN (${TASK_COUNTS_SQL}) tc ON tc.target_repo = r.full_name
 WHERE NOT ${isMirrorSql("r.full_name")}
 ORDER BY r.onboarded_at DESC LIMIT $1 OFFSET $2`;

const READABLE_ONLY_SQL = REPOS_WITH_COUNTS_SQL.replace(
  " ORDER BY",
  " AND lower(r.full_name) = ANY($3::text[]) ORDER BY",
);

const ONBOARDED_TOTAL_SQL = `SELECT count(*)::int as total FROM lore.repos WHERE ${NOT_A_MIRROR_SQL}`;
const READABLE_TOTAL_SQL = `${ONBOARDED_TOTAL_SQL} AND lower(full_name) = ANY($1::text[])`;

/** Returns a page of repos with pipeline task counts plus the unpaged total. */
export async function getOnboardedReposWithCounts(
  pool: Pool,
  limit = 100,
  offset = 0,
  readable: string[] | null = null,
): Promise<{ repos: RepoWithCounts[]; total: number }> {
  const readableLower = readable?.map((name) => name.toLowerCase()) ?? null;
  const [rows, total] = await Promise.all([
    queryRepoRows(pool, limit, offset, readableLower),
    queryRepoTotal(pool, readableLower),
  ]);

  return { repos: rows.map(toRepoWithCounts), total };
}

async function queryRepoRows(
  pool: Pool,
  limit: number,
  offset: number,
  readableLower: string[] | null,
): Promise<Record<string, unknown>[]> {
  const { rows } = readableLower
    ? await pool.query(READABLE_ONLY_SQL, [limit, offset, readableLower])
    : await pool.query(REPOS_WITH_COUNTS_SQL, [limit, offset]);

  return rows;
}

async function queryRepoTotal(
  pool: Pool,
  readableLower: string[] | null,
): Promise<number> {
  const { rows } = readableLower
    ? await pool.query<{ total: number }>(READABLE_TOTAL_SQL, [readableLower])
    : await pool.query<{ total: number }>(ONBOARDED_TOTAL_SQL);

  return rows[0].total;
}

function toRepoWithCounts(row: Record<string, unknown>): RepoWithCounts {
  return {
    ...fromRow<Repo>(REPO_COLUMNS, row),
    taskCount: row.task_count as number,
    activeAgents: row.active_agents as number,
  };
}

/** Returns installation repos that are NOT yet in lore.repos. */
export async function getAvailableRepos(
  pool: Pool,
): Promise<InstallationRepo[]> {
  const [installation, onboarded] = await Promise.all([
    getInstallationRepos(pool),
    getOnboardedRepos(pool),
  ]);

  const onboardedSet = new Set(onboarded.map((r) => r.fullName));

  return installation.filter((r) => !onboardedSet.has(r.full_name));
}

// ── Onboard a repo ──────────────────────────────────────────────────

export interface OnboardResult {
  repo_id: string;
  task_id: string;
  status: string;
  /** Outcome of pointing the repo's GitHub webhook at the Floor ingress (with HMAC secret), for an Update setup. A first onboarding's answer has none: its `enrol` station sets the webhook (#4341). */
  webhook?: EnsureLoreWebhookResult;
}

/** Returned instead of `OnboardResult` when the guard refuses the submission. */
export interface OnboardBlockedResult {
  blocked: OnboardBlock;
  error: string;
  /** The onboard task already in flight, when that is the reason. */
  task_id: string | null;
}

/** What the guarded transaction produced: the two ids, the ticket the task carries and whether the repository's onboarding pull request had not merged, or the refusal. */
type OnboardWrite = QueuedOnboarding | OnboardBlockedResult;

export interface OnboardOptions {
  reonboard?: boolean;
  /** The GitHub environment of the signed-in person; left out, the App acts (FR-034, FR-206, FR-207). */
  env?: NodeJS.ProcessEnv;
  /** Left out, the deployment decides: the floor when one is configured. */
  floorStart?: FloorStart;
  /** Asks GitHub for the repository's numeric ids; left out, the App asks (FR-051). */
  identityOf?: RepoIdentityOf;
  /** `person:<GitHub id>` for a signed-in person, `schedule` for a machine caller (FR-215). */
  startedBy?: string;
  /** Asked inside the transaction, after the repository's row is locked, when that row says the onboarding pull request has merged: throws for a caller GitHub gives less than `admin` (#4341). Left out, nobody is asked. */
  requireAdmin?: () => Promise<void>;
  /** Called inside the transaction with the name the repository's row holds, before anything is written: the request's refusals (a public mirror, a paused installation) are made on that name too, and a throw rolls back. */
  checkStored?: (storedFullName: string) => Promise<void>;
}

type RepoIdentity = RepoRow;

/** Onboards a repo by inserting into lore.repos and submitting an onboard task; guarded against duplicates via per-repo advisory lock (#968). */
export async function onboardRepo(
  pool: Pool,
  fullName: string,
  options: OnboardOptions = {},
): Promise<OnboardResult | OnboardBlockedResult> {
  const floorStart = options.floorStart ?? floorStartFor(pool, options.env);
  const github = await resolvedGithubIdentity(fullName, options.identityOf);
  const written = await writeOnboardTx(
    pool,
    { ...repoIdentity(fullName), github },
    options,
  );

  if ("blocked" in written) {
    return written;
  }
  const queued = { ...written, asked: fullName };
  const webhook = await webhookOfRequest(pool, queued, options);

  await floorStart(floorOnboardingOf(queued, options));

  return onboarded(written, webhook);
}

/** What was queued on the stored row, with the name the caller asked for: GitHub resolved that name to the repository's id and the caller's level was decided on it, so every GitHub call of the request is made on it and none on the stored name, which may have been given to another repository since a rename (#4341). */
type Queued = QueuedOnboarding & { asked: string };

/** An Update setup sets the webhook and LORE_INGEST_URL inside the administrator's request, with their token. A first onboarding sets neither here: its `enrol` station does, as the App. */
async function webhookOfRequest(
  pool: Pool,
  queued: Queued,
  options: OnboardOptions,
): Promise<EnsureLoreWebhookResult | undefined> {
  return queued.first
    ? undefined
    : ensuredWebhook(queued.asked, options.env, pool, queued.fullName);
}

function floorOnboardingOf(
  queued: Queued,
  options: OnboardOptions,
): FloorOnboarding {
  return {
    repo: queued.fullName,
    githubRepo: queued.asked,
    taskId: queued.taskId,
    ticket: queued.ticket,
    first: queued.first,
    credential: options.env?.GITHUB_TOKEN,
    startedBy: options.startedBy ?? "schedule",
  };
}

function onboarded(
  written: { repoId: string; taskId: string },
  webhook: EnsureLoreWebhookResult | undefined,
): OnboardResult {
  return {
    repo_id: written.repoId,
    task_id: written.taskId,
    status: "onboarding-agent-spawned",
    ...(webhook ? { webhook } : {}),
  };
}

/** Every downstream write keys on both halves, so a name that does not split is refused before any connection is taken. */
function repoIdentity(fullName: string): RepoIdentity {
  const [owner, name] = fullName.split("/");

  enforceTrue(
    !(!owner || !name),
    Error,
    `Invalid repo full_name: "${fullName}". Expected "owner/repo" format.`,
  );

  return { fullName, owner, name };
}

/** Runs the onboarding write on its own connection, rolling back anything the write left open. The rollback is unconditional on failure and swallowed: the connection is about to be released either way, and a failed rollback must not replace the error that caused it. */
async function writeOnboardTx(
  pool: Pool,
  identity: RepoIdentity,
  options: OnboardWriteOptions,
): Promise<OnboardWrite> {
  const client = await pool.connect();

  try {
    return await writeOnboard(client, identity, options);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

type OnboardWriteOptions = Pick<
  OnboardOptions,
  "reonboard" | "requireAdmin" | "checkStored"
>;

/** Runs both writes (repos upsert + task) on ONE connection + transaction, holding per-repo advisory lock to avoid deadlocks and ensure atomicity. */
async function writeOnboard(
  client: PoolClient,
  asked: RepoIdentity,
  options: OnboardWriteOptions,
): Promise<OnboardWrite> {
  const { decision, state, fullName } = await beginAndDecide(
    client,
    asked,
    options,
  );

  if (!decision.allowed) {
    return refuseOnboard(client, fullName, decision);
  }
  await enforceFirstCanRun(client, { fullName, state, github: asked.github });
  const stored = { ...repoIdentity(fullName), github: asked.github };
  const queued = await queueLocked(client, stored, state);

  await client.query("COMMIT");

  return queued;
}

/** What a first onboarding needs before anything is written: the repository's GitHub id, and a stations service whose build checks the run's starter. An Update setup needs neither. */
async function enforceFirstCanRun(
  client: PoolClient,
  first: {
    fullName: string;
    state: Pick<OnboardState, "onboardingPrMerged">;
    github: RepoIdentity["github"];
  },
): Promise<void> {
  enforceGithubIdForFirst(first.fullName, first.state, first.github);

  if (!first.state.onboardingPrMerged) {
    await enforceStationsEnrolFirst(client, first.fullName);
  }
}

/** A first onboarding is queued only for a repository GitHub gave an id for: the run's checks compare against it. An Update setup keeps the id its row already holds. */
function enforceGithubIdForFirst(
  fullName: string,
  state: Pick<OnboardState, "onboardingPrMerged">,
  github: RepoIdentity["github"],
): void {
  enforceTrue(
    state.onboardingPrMerged || github !== undefined,
    apiError(503),
    `GitHub did not answer ${fullName}'s repository id, so its onboarding was not queued; try again`,
  );
}

/** The advisory lock is taken INSIDE the transaction so it releases with it — two concurrent submissions for one repo must not both read a clear state. The level is decided on the locked rows of the repository, found by its name in any letter case and by its GitHub id: one whose onboarding pull request has merged needs `admin`, whatever the request's `reonboard` says. */
async function beginAndDecide(
  client: PoolClient,
  asked: RepoIdentity,
  options: OnboardWriteOptions,
): Promise<Decided> {
  await client.query("BEGIN");
  const { fullName, state } = await lockedOnboardState(
    client,
    asked.fullName,
    asked.github?.id,
  );

  if (state.onboardingPrMerged) {
    await options.requireAdmin?.();
  }
  await options.checkStored?.(fullName);

  return { decision: decideOnboard(fullName, state, options), state, fullName };
}

interface Decided {
  decision: OnboardDecision;
  state: OnboardState;
  /** The spelling the repository's row holds, which every write below uses. */
  fullName: string;
}

/** The transaction is already open when a refusal lands, so the rollback belongs with the message that explains it. */
async function refuseOnboard(
  client: PoolClient,
  fullName: string,
  decision: Extract<OnboardDecision, { allowed: false }>,
): Promise<OnboardBlockedResult> {
  const { block, message, taskId } = decision;

  await client.query("ROLLBACK");
  console.log(`[onboard] Refused ${fullName} (${block}): ${message}`);

  return { blocked: block, error: message, task_id: taskId };
}
