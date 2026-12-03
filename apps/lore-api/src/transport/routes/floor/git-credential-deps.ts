import type { Pool } from "pg";
import { PgGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-pg.js";
import { PlatformGitHub } from "@re-cinq/lore-shared/project/lib/platform-github.js";
import { NOT_A_MIRROR_SQL } from "@re-cinq/lore-shared/project/settings/settings-sql.js";
import { loreAppLogin } from "@re-cinq/lore-shared/project/github-installations/lore-app-login.js";
import { floorClientFrom } from "@re-cinq/lore-shared/floor/floor-client.js";
import type { RunStartRow } from "@re-cinq/lore-shared/floor/run-starts.js";
import {
  settleHandover,
  storeMintedToken,
  type HandoverOutcome,
  type MintedInstallationToken,
} from "../../../outbound/installation-token-store.js";
import { loreAppUserIdReader } from "./lore-app-user-id.js";
import { githubNamesAnotherId } from "../../../work/repo/github-repo-identity.js";
import { repoIdentityRefused } from "../../../work/repo/repo-identity-refused.js";

export type Access = "read" | "write";

/** One mint as the audit log records it. The actor is the caller's identity, never its bearer: the bearer is the shared secret. */
export interface GitCredentialMint {
  repo: string;
  access: Access;
  actor: "floor";
  /** The floor's schedule the request named, for a run issued on the floor's word because lore-api held no start record of it (`specs/visit-gateway-token` FR-051). */
  floorSchedule?: string;
}

export interface RepoRecord {
  githubId: number | null;
  settings: unknown;
}

/** What `lore.run_starts` holds of a run that the credential decision needs. */
export type RecordedRunStart = Pick<
  RunStartRow,
  "startKind" | "actorGithubId" | "githubRepoId"
>;

/** Where a minted token is kept sealed before hand-over, and where its row settles (FR-453, FR-454). */
export interface InstallationTokenHandover {
  store: (minted: MintedInstallationToken) => Promise<string>;
  settle: (
    id: string,
    isRunActive: () => Promise<boolean>,
  ) => Promise<HandoverOutcome>;
}

/** The accepted shared tokens (none when this deployment does not serve an external floor), the minter, the onboarded-repo check and the audit sink. */
export interface FloorGitCredentialDeps {
  tokens: string[];
  mint: (repo: string, access: Access, repoId?: number) => Promise<string>;
  /** `mint` with the expiry GitHub reports; with `handover`, a token for a run is stored before it is handed over. */
  mintExpiring?: (
    repo: string,
    access: Access,
    repoId?: number,
  ) => Promise<{ token: string; expiresAt: Date }>;
  handover?: InstallationTokenHandover;
  isOnboarded: (repo: string) => Promise<boolean>;
  /** Whether the repository's row has no github_id or shares it with another row (FR-052, FR-053). */
  identityRefused?: (repo: string) => Promise<boolean>;
  audit: (mint: GitCredentialMint) => Promise<void>;
  /** How the run started, by the floor's run id; null when nothing recorded it. */
  runStart?: (runId: string) => Promise<RecordedRunStart | null>;
  /** GitHub's permission, as the App, for the user with this numeric id on the repository. */
  permissionOf?: (repo: string, userId: number) => Promise<string>;
  /** Whether this numeric id is the bot user of Lore's own GitHub App, which counts as write without a collaborator level. */
  isLoreApp?: (repo: string, userId: number) => Promise<boolean>;
  cancelRun?: (runId: string) => Promise<void>;
  /** The repository's GitHub numeric id and raw settings (FR-184, FR-211). */
  repoRecord?: (repo: string) => Promise<RepoRecord | null>;
  /** The repository the floor's own record of the run names, in the floor's spelling (`floorRepoOf`), `repo: null` for a run of no repository; null when the floor has no such run. Binds a run lore-api holds no start record of (`specs/visit-gateway-token` FR-051). */
  runRepo?: (runId: string) => Promise<{ repo: string | null } | null>;
  /** Whether the floor has the run and it has not finished (FR-188). */
  runOpen?: (runId: string) => Promise<boolean>;
  /** Whether the visit exists, is of this run and has not reported (FR-189). */
  visitOpenFor?: (visitId: string, runId: string) => Promise<boolean>;
}

/** Wires Postgres, GitHub App, and floor-client adapters for `POST /api/floor/git-credential`. */
export function liveFloorGitCredentialDeps(
  getPool: () => Pool | null,
): FloorGitCredentialDeps {
  const pool = getPool();
  const github = appGithub(pool);

  return {
    tokens: configuredTokens(process.env.FLOOR_GIT_CREDENTIAL_TOKEN),
    handover: pool ? poolHandover(pool) : undefined,
    ...githubCredentialDeps(github),
    ...poolCredentialDeps(pool),
    ...floorLivenessDeps(),
  };
}

/** GitHub as Lore's own App, its installations read from the pool when there is one. */
export function appGithub(pool: Pool | null): PlatformGitHub {
  return new PlatformGitHub(
    process.env,
    pool ? new PgGithubInstallations(pool) : undefined,
  );
}

function githubCredentialDeps(github: PlatformGitHub) {
  return {
    mint: (repo: string, access: Access, repoId?: number) =>
      github.getInstallationToken(repo, podPermissions(access), repoId),
    mintExpiring: (repo: string, access: Access, repoId?: number) =>
      github.getInstallationTokenWithExpiry(
        repo,
        podPermissions(access),
        repoId,
      ),
    ...starterAccessReaders(github),
  };
}

/** How a starter's access to a repository is read as the App: GitHub's permission for the user with that numeric id, and whether that id is Lore's own App's bot user. */
export function starterAccessReaders(github: PlatformGitHub) {
  return {
    permissionOf: (repo: string, userId: number) =>
      github.permissionOfUserId(repo, userId),
    isLoreApp: async (repo: string, userId: number) =>
      (await LORE_APP_USER_ID(repo, github)) === userId,
  };
}

const LORE_APP_USER_ID = loreAppUserIdReader(loreAppLogin);

/** Undefined while no encryption key is configured: a token cannot be stored sealed, so the route hands it over as it did before storage. */
function poolHandover(pool: Pool): InstallationTokenHandover | undefined {
  const key = process.env.LORE_USER_TOKEN_ENCRYPTION_KEY;

  if (!key) {
    return undefined;
  }

  return {
    store: (minted) => storeMintedToken(pool, minted, key),
    settle: (id, isRunActive) => settleHandover(pool, id, isRunActive),
  };
}

/** `current,next` while a rotation is under way, so neither side has to restart at the same moment. Each is trimmed: a secret written through a pipe often ends in a newline, and an HTTP header never carries one. */
export function configuredTokens(stored = ""): string[] {
  return stored
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

/** What a pod token may do: a read clones, a write pushes a branch (workflow files included: onboarding and loop tickets touch them) and opens or comments on its pull request. Never secrets, hooks or checks. */
export function podPermissions(access: Access): Record<string, Access> {
  if (access === "read") {
    return { contents: "read", metadata: "read" };
  }

  return {
    contents: "write",
    pull_requests: "write",
    issues: "write",
    workflows: "write",
    metadata: "read",
  };
}

function poolCredentialDeps(pool: Pool | null) {
  return {
    repoRecord: (repo: string) => repoRecordOf(pool, repo),
    isOnboarded: (repo: string) => isOnboarded(pool, repo),
    identityRefused: (repo: string) => repoIdentityOrRenameRefused(pool, repo),
    audit: (mint: GitCredentialMint) => auditMint(pool, mint),
    runStart: (runId: string) => runStartOf(pool, runId),
  };
}

const SELECT_REPO_RECORD_SQL =
  "SELECT github_id, settings FROM lore.repos WHERE LOWER(full_name) = LOWER($1)";

/** The requested repository's GitHub numeric id and raw settings, from `lore.repos`. */
export async function repoRecordOf(
  pool: Pool | null,
  repo: string,
): Promise<RepoRecord | null> {
  const found = await pool?.query<{
    github_id: string | null;
    settings: unknown;
  }>(SELECT_REPO_RECORD_SQL, [repo]);
  const row = found?.rows.at(0);

  return row
    ? {
        githubId: row.github_id === null ? null : Number(row.github_id),
        settings: row.settings,
      }
    : null;
}

/** Matched regardless of letter case: the floor names a repository in lowercase (`floorRepoOf`), while `lore.repos.full_name` keeps GitHub's spelling, so `re-cinq/otto` must find `re-cinq/Otto`. */
export async function isOnboarded(
  pool: Pool | null,
  repo: string,
): Promise<boolean> {
  const found = await pool?.query(
    `SELECT 1 FROM lore.repos WHERE LOWER(full_name) = LOWER($1) AND ${NOT_A_MIRROR_SQL}`,
    [repo],
  );

  return Boolean(found?.rowCount);
}

async function repoIdentityOrRenameRefused(
  pool: Pool | null,
  repo: string,
): Promise<boolean> {
  return (
    (await repoIdentityRefused(() => pool)(repo)) ||
    (await renamedAway(pool, repo))
  );
}

/** Whether GitHub names this repository by an id other than the one the row records: the name now belongs to a different repository (FR-050). */
async function renamedAway(pool: Pool | null, repo: string): Promise<boolean> {
  const found = await pool?.query<{ github_id: string | null }>(
    "SELECT github_id FROM lore.repos WHERE LOWER(full_name) = LOWER($1)",
    [repo],
  );
  const row = found?.rows.at(0);

  return row?.github_id ? githubNamesAnotherId(repo, row.github_id) : false;
}

async function auditMint(
  pool: Pool | null,
  { repo, access, actor, floorSchedule }: GitCredentialMint,
): Promise<void> {
  await pool?.query(
    "INSERT INTO pipeline.audit_log (event_type, repo, actor, payload) VALUES ('git_credential_mint', $1, $2, $3)",
    [repo, actor, JSON.stringify({ access, floor_schedule: floorSchedule })],
  );
}

const SELECT_RUN_START_SQL =
  "SELECT start_kind, actor_github_id, github_repo_id FROM lore.run_starts WHERE run_id = $1";

/** The recorded start of a floor run, or null when none was recorded (FR-219). */
export async function runStartOf(
  pool: Pool | null,
  runId: string,
): Promise<RecordedRunStart | null> {
  const found = await pool?.query<{
    start_kind: RecordedRunStart["startKind"];
    actor_github_id: string | null;
    github_repo_id: string;
  }>(SELECT_RUN_START_SQL, [runId]);
  const row = found?.rows.at(0);

  return row ? mapRunStartRow(row) : null;
}

function mapRunStartRow(row: {
  start_kind: RecordedRunStart["startKind"];
  actor_github_id: string | null;
  github_repo_id: string;
}): RecordedRunStart {
  return {
    startKind: row.start_kind,
    actorGithubId:
      row.actor_github_id === null ? null : Number(row.actor_github_id),
    githubRepoId: Number(row.github_repo_id),
  };
}

function floorLivenessDeps() {
  return {
    runRepo: repoOfFloorRun,
    runOpen: runIsOpen,
    visitOpenFor: visitIsOpenFor,
    cancelRun: cancelStarterRun,
  };
}

async function repoOfFloorRun(
  runId: string,
): Promise<{ repo: string | null } | null> {
  const found = await floorClientFrom(process.env).runs.get(runId);

  return found === null ? null : { repo: found.run.repo };
}

async function runIsOpen(runId: string): Promise<boolean> {
  const found = await floorClientFrom(process.env).runs.get(runId);

  return found !== null && found.run.finishedAt === null;
}

async function visitIsOpenFor(
  visitId: string,
  runId: string,
): Promise<boolean> {
  const visit = await floorClientFrom(process.env).stationRuns.get(visitId);

  return visit !== null && visit.runId === runId && visit.report === null;
}

async function cancelStarterRun(runId: string): Promise<void> {
  await floorClientFrom(process.env).runs.cancel(runId, "starter_below_write");
}
