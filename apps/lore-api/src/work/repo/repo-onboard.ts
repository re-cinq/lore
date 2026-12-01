import type { Pool, PoolClient } from "pg";
import {
  createPipelineTask,
  decideOnboard,
  onboardLockKey,
  onboardTicketBody,
  onboardUpdateTicketBody,
  toOnboardState,
  IN_FLIGHT_TASK_STATUSES,
  ONBOARD_IN_FLIGHT_TASK_SQL,
  ONBOARD_REPO_STATE_SQL,
  type OnboardBlock,
  type OnboardDecision,
  type OnboardRepoRow,
  type OnboardTicketOptions,
  type OnboardState,
  type OnboardTaskRow,
} from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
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
  markRunningOnFloor,
  type FloorOnboarding,
  type FloorStart,
} from "./onboard-on-floor.js";
import { resolvedGithubIdentity } from "./github-repo-identity.js";
import { upsertRepo, type RepoRow } from "./repo-row-upsert.js";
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
  /** Outcome of pointing the repo's GitHub webhook at the Floor ingress (with HMAC secret). */
  webhook: EnsureLoreWebhookResult;
}

/** Returned instead of `OnboardResult` when the guard refuses the submission. */
export interface OnboardBlockedResult {
  blocked: OnboardBlock;
  error: string;
  /** The onboard task already in flight, when that is the reason. */
  task_id: string | null;
}

/** What the guarded transaction produced: the two ids and the ticket the task carries, or the refusal. */
type OnboardWrite =
  { repoId: string; taskId: string; ticket: string } | OnboardBlockedResult;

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
    { reonboard: options.reonboard },
  );

  if ("blocked" in written) {
    return written;
  }
  const webhook = await ensuredWebhook(fullName, options.env, pool);

  await floorStart(floorOnboardingOf(fullName, written, options));

  return onboarded(written, webhook);
}

function floorOnboardingOf(
  repo: string,
  written: { taskId: string; ticket: string },
  options: OnboardOptions,
): FloorOnboarding {
  return {
    repo,
    taskId: written.taskId,
    ticket: written.ticket,
    credential: options.env?.GITHUB_TOKEN,
    startedBy: options.startedBy ?? "schedule",
  };
}

function onboarded(
  written: { repoId: string; taskId: string },
  webhook: EnsureLoreWebhookResult,
): OnboardResult {
  return {
    repo_id: written.repoId,
    task_id: written.taskId,
    status: "onboarding-agent-spawned",
    webhook,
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

interface OnboardWriteOptions {
  reonboard?: boolean;
}

/** Runs both writes (repos upsert + task) on ONE connection + transaction, holding per-repo advisory lock to avoid deadlocks and ensure atomicity. */
async function writeOnboard(
  client: PoolClient,
  { fullName, owner, name, github }: RepoIdentity,
  options: OnboardWriteOptions,
): Promise<OnboardWrite> {
  const { decision, state } = await beginAndDecide(client, fullName, options);

  if (!decision.allowed) {
    return refuseOnboard(client, fullName, decision);
  }
  const ticket = ticketFor(fullName, state, {
    testCommandsDeclared: await testCommandsDeclared(client, fullName),
  });
  const written = await insertRepoAndTask(
    client,
    { fullName, owner, name, github },
    ticket,
  );

  await client.query("COMMIT");

  return { ...written, ticket };
}

/** The advisory lock is taken INSIDE the transaction so it releases with it — two concurrent submissions for one repo must not both read a clear state. */
async function beginAndDecide(
  client: PoolClient,
  fullName: string,
  options: Pick<OnboardWriteOptions, "reonboard">,
): Promise<{ decision: OnboardDecision; state: OnboardState }> {
  await client.query("BEGIN");
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
    onboardLockKey(fullName),
  ]);
  const state = await readOnboardState(client, fullName);

  return { decision: decideOnboard(fullName, state, options), state };
}

/** Reads the repo's onboarding state on `client`, which must already hold the per-repo advisory lock. */
async function readOnboardState(
  client: PoolClient,
  fullName: string,
): Promise<OnboardState> {
  const { rows: repoRows } = await client.query<OnboardRepoRow>(
    ONBOARD_REPO_STATE_SQL,
    [fullName],
  );
  const { rows: taskRows } = await client.query<OnboardTaskRow>(
    ONBOARD_IN_FLIGHT_TASK_SQL,
    [fullName, [...IN_FLIGHT_TASK_STATUSES]],
  );

  return toOnboardState(repoRows[0], taskRows[0]);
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

/** The ticket the onboard line implements, chosen by the repo's STATE rather than by the `reonboard` flag: the repo page's button always sends that flag, so a first enrolment raised from it must still get the onboarding ticket, and only a repo whose onboarding PR has merged gets the update one. */
function ticketFor(
  fullName: string,
  state: Pick<OnboardState, "onboardingPrMerged">,
  options: OnboardTicketOptions,
): string {
  return state.onboardingPrMerged
    ? onboardUpdateTicketBody(fullName, options)
    : onboardTicketBody(fullName, options);
}

/** Whether `lore.repos.settings.test_commands` already declares the test-command manifest. */
async function testCommandsDeclared(
  client: PoolClient,
  fullName: string,
): Promise<boolean> {
  const { rows } = await client.query<{ settings?: unknown }>(
    "SELECT settings FROM lore.repos WHERE full_name = $1",
    [fullName],
  );
  const settings = rows[0]?.settings as { test_commands?: unknown } | null;

  return (settings?.test_commands ?? null) !== null;
}

/** The repo row FIRST, then its task. The order is load-bearing: the task's trust gate reads that row, so a task created before it would be judged against a repo that does not exist yet. Re-onboarding refreshes the timestamp rather than inserting a second row. */
async function insertRepoAndTask(
  client: PoolClient,
  identity: RepoIdentity,
  ticket: string,
): Promise<{ repoId: string; taskId: string }> {
  const repoId = await upsertRepo(client, identity);
  const task = await createPipelineTask(client, {
    description: ticket,
    taskType: "onboard",
    targetRepo: identity.fullName,
    createdBy: "onboard-system",
    contextBundle: { repo: identity.fullName },
  });

  // Created already running: the floor runs it, and nothing may claim it as pending.
  await markRunningOnFloor(client, task.task_id);

  return { repoId, taskId: task.task_id };
}
