import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import Boom from "@hapi/boom";
import type { Pool } from "pg";
import { z } from "zod";
import { extractBearer } from "@re-cinq/lore-shared/http/bearer.js";
import { secretEquals } from "@re-cinq/lore-shared/lib/secret-equals.js";
import { PgGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-pg.js";
import { PlatformGitHub } from "@re-cinq/lore-shared/project/lib/platform-github.js";
import {
  zodResponse,
  type DeclaredErrorStatus,
} from "../../http/zod-response.js";
import { NOT_A_MIRROR_SQL } from "@re-cinq/lore-shared/project/settings/settings-sql.js";
import { floorClientFrom } from "@re-cinq/lore-shared/floor/floor-client.js";
import type { RunStartRow } from "@re-cinq/lore-shared/floor/run-starts.js";
import { githubNamesAnotherId } from "../../../work/repo/github-repo-identity.js";
import { repoIdentityRefused } from "../../../work/repo/repo-identity-refused.js";
import { zodValidate } from "../../http/zod-validate.js";
import {
  githubHost,
  githubHostPattern,
} from "@re-cinq/lore-shared/github-host.js";

const FloorGitCredentialBody = z.object({
  repoUrl: z.string().min(1),
  access: z.enum(["read", "write"]),
  /** The floor's run and visit asking; an older floor sends neither (`specs/visit-gateway-token` FR-047). */
  runId: z.string().min(1).optional(),
  visitId: z.string().min(1).optional(),
});

const GitCredentialPair = z.object({
  username: z.string(),
  password: z.string(),
});

/** `owner/name` of a repository url on the configured GitHub host (optional `.git` and trailing slash), or null for any other host or shape. */
export function repoOfUrl(
  repoUrl: string,
  host: string = githubHost(),
): string | null {
  const match = new RegExp(
    `^https://${githubHostPattern(host)}/([^/\\s]+)/([^/\\s]+?)(?:\\.git)?/?$`,
  ).exec(repoUrl);

  return match ? `${match[1]}/${match[2]}` : null;
}

type Access = z.infer<typeof FloorGitCredentialBody>["access"];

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

const ROUTE_DOC = {
  name: "FloorGitCredential",
  description:
    "A freshly minted installation token for the requested repo, as the git credential-helper username/password pair",
  errors: [400, 401, 403, 404] as DeclaredErrorStatus[],
};

/** The git-credential provider an external floor engine asks for a repo token; its own shared bearer (`FLOOR_GIT_CREDENTIAL_TOKEN`) is the auth, so no bearer scope applies. Served only to callers inside the cluster: a request that came through the ingress is answered 404. */
export function floorGitCredentialRoute(
  getPool: () => Pool | null,
): ServerRoute {
  return {
    method: "POST",
    path: "/api/floor/git-credential",
    options: zodResponse(
      {
        auth: false,
        ext: { onPreAuth: { method: inClusterOnly } },
        validate: { payload: zodValidate(FloorGitCredentialBody) },
      },
      GitCredentialPair,
      ROUTE_DOC,
    ),
    handler: (request, h) => serveFloorGitCredential(getPool, request, h),
  };
}

/** Answers a proxied request as if the route did not exist, before its bearer or body is read. */
function inClusterOnly(request: Request, h: ResponseToolkit): symbol {
  if (cameThroughProxy(request.headers)) {
    throw Boom.notFound();
  }

  return h.continue;
}

/** Headers an ingress controller or load balancer adds to every request it passes on. The floor calls lore-api's Service directly and sends none of them. */
const PROXY_HEADERS = ["x-forwarded-for", "x-real-ip", "forwarded"];

/** True when the request reached lore-api through a proxy such as the public ingress rather than straight from inside the cluster. */
export function cameThroughProxy(
  headers: Record<string, string | string[] | undefined>,
): boolean {
  return PROXY_HEADERS.some((name) => headers[name] !== undefined);
}

async function serveFloorGitCredential(
  getPool: () => Pool | null,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const body = request.payload as z.infer<typeof FloorGitCredentialBody>;
  const result = await handleFloorGitCredential(
    liveDeps(getPool),
    extractBearer(request.headers.authorization) ?? "",
    body,
  );

  if (result.code !== 200) {
    // A refusal is a handled answer, so nothing else records it; every Otto pod died in init for a day before anyone saw the 403 behind the floor's 502.
    console.warn(
      `[git-credential] refused ${result.code} ${result.body.error} for ${body.repoUrl} (${body.access})`,
    );
  }

  return h.response(result.body).code(result.code);
}

function liveDeps(getPool: () => Pool | null): FloorGitCredentialDeps {
  const pool = getPool();
  const github = new PlatformGitHub(
    process.env,
    pool ? new PgGithubInstallations(pool) : undefined,
  );

  return {
    tokens: configuredTokens(process.env.FLOOR_GIT_CREDENTIAL_TOKEN),
    mint: (repo, access) =>
      github.getInstallationToken(repo, podPermissions(access)),
    isOnboarded: (repo) => isOnboarded(pool, repo),
    identityRefused: (repo) => repoIdentityOrRenameRefused(pool, repo),
    audit: (mint) => auditMint(pool, mint),
    runStart: (runId) => runStartOf(pool, runId),
    permissionOf: (repo, userId) => github.permissionOfUserId(repo, userId),
    cancelRun: cancelStarterRun,
  };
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

async function cancelStarterRun(runId: string): Promise<void> {
  await floorClientFrom(process.env).runs.cancel(runId, "starter_below_write");
}

/** The recorded start of a floor run, or null when none was recorded (FR-219). */
async function runStartOf(
  pool: Pool | null,
  runId: string,
): Promise<RecordedRunStart | null> {
  const found = await pool?.query<{
    start_kind: RecordedRunStart["startKind"];
    actor_github_id: string | null;
  }>(
    "SELECT start_kind, actor_github_id FROM lore.run_starts WHERE run_id = $1",
    [runId],
  );
  const row = found?.rows.at(0);

  return row
    ? {
        startKind: row.start_kind,
        actorGithubId:
          row.actor_github_id === null ? null : Number(row.actor_github_id),
      }
    : null;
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

async function auditMint(
  pool: Pool | null,
  { repo, access, actor }: GitCredentialMint,
): Promise<void> {
  await pool?.query(
    "INSERT INTO pipeline.audit_log (event_type, repo, actor, payload) VALUES ('git_credential_mint', $1, $2, $3)",
    [repo, actor, JSON.stringify({ access })],
  );
}

/** One mint as the audit log records it. The actor is the caller's identity, never its bearer: the bearer is the shared secret. */
export interface GitCredentialMint {
  repo: string;
  access: Access;
  actor: "floor";
}

/** The accepted shared tokens (none when this deployment does not serve an external floor), the minter, the onboarded-repo check and the audit sink. */
export interface FloorGitCredentialDeps {
  tokens: string[];
  mint: (repo: string, access: Access) => Promise<string>;
  isOnboarded: (repo: string) => Promise<boolean>;
  /** Whether the repository's row has no github_id or shares it with another row (FR-052, FR-053). */
  identityRefused?: (repo: string) => Promise<boolean>;
  audit: (mint: GitCredentialMint) => Promise<void>;
  /** How the run started, by the floor's run id; null when nothing recorded it. */
  runStart?: (runId: string) => Promise<RecordedRunStart | null>;
  /** GitHub's permission, as the App, for the user with this numeric id on the repository. */
  permissionOf?: (repo: string, userId: number) => Promise<string>;
  cancelRun?: (runId: string) => Promise<void>;
}

/** What `lore.run_starts` holds of a run that the credential decision needs. */
export type RecordedRunStart = Pick<RunStartRow, "startKind" | "actorGithubId">;

const WRITE_LEVELS = new Set(["write", "maintain", "admin"]);

export type FloorGitCredentialResult =
  | { code: 200; body: { username: string; password: string } }
  | { code: 400 | 401 | 403 | 503; body: { error: string } };

export async function handleFloorGitCredential(
  deps: FloorGitCredentialDeps,
  bearer: string,
  body: z.infer<typeof FloorGitCredentialBody>,
): Promise<FloorGitCredentialResult> {
  const repo = repoOfUrl(body.repoUrl);
  const denied =
    refusal(deps.tokens, bearer, repo) ??
    (await repoGate(deps, repo)) ??
    (await starterGate(deps, repo!, body.runId));

  if (denied) {
    return denied;
  }
  const password = await deps.mint(repo!, body.access);

  await deps.audit({ repo: repo!, access: body.access, actor: "floor" });

  return { code: 200, body: { username: "x-access-token", password } };
}

async function repoGate(
  deps: FloorGitCredentialDeps,
  repo: string | null,
): Promise<FloorGitCredentialResult | null> {
  if (!repo || !(await deps.isOnboarded(repo))) {
    return { code: 403, body: { error: "repo-not-onboarded" } };
  }

  return (await deps.identityRefused?.(repo))
    ? { code: 403, body: { error: "repo-identity-unresolved" } }
    : null;
}

/** Refuses a run whose starter cannot write (FR-081, FR-082, FR-210, FR-213) or that records no start (FR-219). Without a runId (an older floor) it lets the request through and logs the repository. */
async function starterGate(
  deps: FloorGitCredentialDeps,
  repo: string,
  runId: string | undefined,
): Promise<FloorGitCredentialResult | null> {
  if (!runId || !deps.runStart) {
    console.warn(
      `[git-credential] no runId sent for ${repo}; starter unchecked`,
    );

    return null;
  }
  const start = await deps.runStart(runId);

  return start
    ? checkStarterWrite(deps, repo, runId, start)
    : { code: 403, body: { error: "run_start_unknown" } };
}

async function checkStarterWrite(
  deps: FloorGitCredentialDeps,
  repo: string,
  runId: string,
  start: RecordedRunStart,
): Promise<FloorGitCredentialResult | null> {
  if (await starterMayWrite(deps, repo, start)) {
    return null;
  }
  await deps.cancelRun?.(runId);

  return { code: 403, body: { error: "starter_below_write" } };
}

async function starterMayWrite(
  deps: FloorGitCredentialDeps,
  repo: string,
  start: RecordedRunStart,
): Promise<boolean> {
  if (start.startKind === "schedule") {
    return true;
  }

  if (start.actorGithubId === null || !deps.permissionOf) {
    return false;
  }

  return WRITE_LEVELS.has(await deps.permissionOf(repo, start.actorGithubId));
}

function refusal(
  tokens: string[],
  bearer: string,
  repo: string | null,
): FloorGitCredentialResult | null {
  if (tokens.length === 0) {
    return { code: 503, body: { error: "not-configured" } };
  }

  if (!bearer || !tokens.some((token) => secretEquals(bearer, token))) {
    return { code: 401, body: { error: "bad-token" } };
  }

  return repo ? null : { code: 400, body: { error: "not-a-github-repo-url" } };
}

/** `current,next` while a rotation is under way, so neither side has to restart at the same moment. Each is trimmed: a secret written through a pipe often ends in a newline, and an HTTP header never carries one. */
export function configuredTokens(stored = ""): string[] {
  return stored
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}
