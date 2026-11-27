import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import type { Server } from "@hapi/hapi";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { useMirrorOwner } from "@re-cinq/lore-shared/floor/floor-client.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { buildServer } from "../../../app/build-server.js";
import { sealSecret } from "../../../outbound/secret-cipher.js";

const ADMIN_TOKEN = "lore_admin_service_token";
const WRITE_TOKEN = "lore_write_service_token";
const STATION_TOKEN = "lore_station_service_token";
const WEBHOOK_URL = "https://lore-events.example.com/api/events";
const SHARED_SECRET = "shared-webhook-secret-for-test";
const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const FIXED_NOW = new Date("2026-11-26T12:00:00.000Z");
const USE_EARLIER = new Date("2026-11-20T08:00:00.000Z");
const USE_LATEST = new Date("2026-11-25T15:30:00.000Z");
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

interface RepoRecord {
  id: string;
  owner: string;
  name: string;
  full_name: string;
  github_id: string;
  owner_id: string;
  default_branch: string;
  webhook_secret: string | null;
  webhook_moved: boolean;
  workflow_moved: boolean;
  token_moved: boolean;
  ci_auth_mode: string | null;
  last_error: string | null;
  onboarded_at: string;
  onboarding_pr_url: string | null;
  onboarding_pr_merged: boolean;
  settings: Record<string, unknown>;
  extraColumns: Record<string, unknown>;
}

interface SharedUseRow {
  used_at: Date;
  caller: string | null;
  github_repo_id: number | null;
}

describe("GET /api/admin/repository-moves report (FR-363, FR-364, FR-365, FR-367, FR-368)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: FIXED_NOW, toFake: ["Date"] });
    configureEnv();
    useMirrorOwner(async () => null);
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };
    setPool(null as never);
    useMirrorOwner(null);
  });

  it.extend({
    spec: [
      "specs/machine-callers-own-credentials/spec.md#FR-363",
      "specs/machine-callers-own-credentials/spec.md#FR-364",
      "specs/machine-callers-own-credentials/spec.md#FR-365",
      "specs/machine-callers-own-credentials/spec.md#FR-367",
    ],
  })(
    "requires admin scope and returns one row per onboarded repository keyed by GitHub numeric id with current name, move flags, and last shared-token use timestamp",
    async () => {
      process.env.LORE_CI_IDENTITY_TOKENS = "false";
      const { server } = serveMoves(
        [
          repoRow("r-1", "acme/moved", "101", {
            webhook_moved: true,
            workflow_moved: false,
            token_moved: true,
            ci_auth_mode: "token",
          }),
          repoRow("r-2", "acme/pending", "202", {
            webhook_moved: false,
            workflow_moved: false,
            token_moved: false,
          }),
        ],
        [
          {
            used_at: USE_EARLIER,
            caller: "lore-ci/1",
            github_repo_id: 101,
          },
          {
            used_at: USE_LATEST,
            caller: "lore-ci/2",
            github_repo_id: 101,
          },
        ],
      );

      const unauthReply = await server.inject({
        method: "GET",
        url: "/api/admin/repository-moves",
      });
      const writeReply = await server.inject({
        method: "GET",
        url: "/api/admin/repository-moves",
        headers: { authorization: `Bearer ${WRITE_TOKEN}` },
      });
      const adminReply = await getRepositoryMoves(server);

      expect({
        unauthStatus: unauthReply.statusCode,
        writeStatus: writeReply.statusCode,
        adminStatus: adminReply.statusCode,
        body: adminReply.result,
      }).toEqual({
        unauthStatus: 401,
        writeStatus: 403,
        adminStatus: 200,
        body: {
          repositories: [
            {
              github_repo_id: 101,
              full_name: "acme/moved",
              webhook_moved: true,
              workflow_moved: false,
              token_moved: true,
              last_shared_token_use_at: USE_LATEST.toISOString(),
              last_error: null,
            },
            {
              github_repo_id: 202,
              full_name: "acme/pending",
              webhook_moved: false,
              workflow_moved: false,
              token_moved: false,
              last_shared_token_use_at: null,
              last_error: null,
            },
          ],
        },
      });
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-368",
  })(
    "records the error of the last failed reconciliation step on the repository and reports it in GET /api/admin/repository-moves",
    async () => {
      process.env.LORE_REPOSITORY_MOVES = "true";
      const sealedPending = sealSecret("pending-secret", ENCRYPTION_KEY);
      const { server, github } = serveMoves(
        [
          repoRow("r-clean", "acme/clean", "301", {
            webhook_secret: sealSecret("clean-secret", ENCRYPTION_KEY),
            webhook_moved: true,
            ci_auth_mode: "identity",
          }),
          repoRow("r-fail", "acme/failing", "302", {
            webhook_secret: sealedPending,
            webhook_moved: false,
            ci_auth_mode: null,
          }),
        ],
        [],
      );

      github.setVariableStatus(403);
      const first = await reconcileAndReport(server, "acme/failing");

      github.setVariableStatus(204);
      github.setPatchStatus(403);
      const second = await reconcileAndReport(server, "acme/failing");

      const firstError = errorForRepo(first.report, 302);
      const secondError = errorForRepo(second.report, 302);
      const cleanError = errorForRepo(second.report, 301);

      expect({
        firstReconcileStatus: first.status,
        secondReconcileStatus: second.status,
        firstHasCiAuthError: Boolean(
          firstError && firstError.includes("LORE_CI_AUTH"),
        ),
        secondErrorReplacedFirst: Boolean(
          secondError &&
          secondError !== firstError &&
          !secondError.includes("LORE_CI_AUTH"),
        ),
        cleanError,
      }).toEqual({
        firstReconcileStatus: 200,
        secondReconcileStatus: 200,
        firstHasCiAuthError: true,
        secondErrorReplacedFirst: true,
        cleanError: null,
      });
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-363" })(
    "refuses a caller with a made-up credential with 401 and reports no repository",
    async () => {
      const { server } = serveMoves([repoRow("r-1", "acme/moved", "101")], []);

      const reply = await server.inject({
        method: "GET",
        url: "/api/admin/repository-moves",
        headers: { authorization: "Bearer lore_made_up_token_nobody_issued" },
      });

      expect({
        status: reply.statusCode,
        leaked: JSON.stringify(reply.result ?? null).includes("acme/moved"),
      }).toEqual({ status: 401, leaked: false });
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-363" })(
    "refuses an admin with an error, never an empty report, when the database query fails",
    async () => {
      const { server, store } = serveMoves(
        [repoRow("r-1", "acme/moved", "101")],
        [],
      );
      const answer = store.pool.query.bind(store.pool);

      (store.pool as unknown as { query: unknown }).query = (
        sql: unknown,
        params?: unknown[],
      ) =>
        String(sql).includes("lore.shared_token_uses u")
          ? Promise.reject(new Error("connection reset"))
          : answer(sql as string, params);

      const reply = await getRepositoryMoves(server);

      expect({
        failed: reply.statusCode >= 500,
        hasRepositories: Boolean(
          (reply.result as { repositories?: unknown } | null)?.repositories,
        ),
      }).toEqual({ failed: true, hasRepositories: false });
    },
  );
});

async function reconcileAndReport(server: Server, repo: string) {
  const reconcile = await postReconcile(server, repo);
  const report = await getRepositoryMoves(server);

  return { status: reconcile.statusCode, report };
}

function getRepositoryMoves(server: Server) {
  return server.inject({
    method: "GET",
    url: "/api/admin/repository-moves",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
  });
}

function postReconcile(server: Server, repo: string) {
  return server.inject({
    method: "POST",
    url: `/api/repos/${repo}/reconcile`,
    headers: { authorization: `Bearer ${STATION_TOKEN}` },
  });
}

function errorForRepo(
  reply: Awaited<ReturnType<typeof getRepositoryMoves>>,
  githubRepoId: number,
): string | null | undefined {
  const doc = reply.result as {
    repositories?: Array<{ github_repo_id: number; last_error: string | null }>;
  };

  return doc.repositories?.find(
    (entry) => entry.github_repo_id === githubRepoId,
  )?.last_error;
}

function serveMoves(repos: RepoRecord[], sharedUses: SharedUseRow[]) {
  const store = createStore(repos, sharedUses);
  const github = installGithubStub();
  const server = buildServer(() => store.pool);

  return { store, github, server };
}

function createStore(initialRepos: RepoRecord[], sharedUses: SharedUseRow[]) {
  const repos = [...initialRepos];
  const adminHash = sha256(ADMIN_TOKEN);
  const writeHash = sha256(WRITE_TOKEN);
  const query = (sql: unknown, params: unknown[] = []) =>
    Promise.resolve(
      runSql({ repos, sharedUses, adminHash, writeHash }, String(sql), params),
    );
  const pool = {
    query,
    connect: () => Promise.resolve({ query, release: () => {} }),
  } as unknown as Pool;

  setPool(pool);

  return { pool, repos };
}

function runSql(
  state: {
    repos: RepoRecord[];
    sharedUses: SharedUseRow[];
    adminHash: string;
    writeHash: string;
  },
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>>; rowCount: number } {
  if (isNoopSql(sql)) {
    return { rows: [], rowCount: 0 };
  }

  if (sql.includes("pipeline.api_tokens")) {
    return handleApiTokenQuery(state.adminHash, state.writeHash, params);
  }

  if (sql.includes("lore.repos")) {
    return handleReposSql(state.repos, state.sharedUses, sql, params);
  }

  if (sql.includes("lore.shared_token_uses")) {
    return handleSharedUseSelect(state.sharedUses);
  }

  return { rows: [], rowCount: 0 };
}

function isNoopSql(sql: string): boolean {
  const trimmed = sql.trim().toUpperCase();

  return (
    trimmed === "BEGIN" ||
    trimmed === "COMMIT" ||
    trimmed === "ROLLBACK" ||
    sql.includes("pg_advisory_xact_lock")
  );
}

function handleApiTokenQuery(
  adminHash: string,
  writeHash: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>>; rowCount: number } {
  const hash = String(params[0] ?? "");

  if (hash === adminHash) {
    return { rows: [tokenRow("tok-admin", ["admin"])], rowCount: 1 };
  }

  if (hash === writeHash) {
    return { rows: [tokenRow("tok-write", ["read", "write"])], rowCount: 1 };
  }

  return { rows: [], rowCount: 0 };
}

function tokenRow(id: string, scopes: string[]): Record<string, unknown> {
  return {
    id,
    scopes,
    kind: "service",
    login: null,
    displayName: null,
    avatarUrl: null,
    repos: [],
    github_repo_ids: null,
    github_id: null,
    githubRepoId: null,
    membership_checked_at: null,
    reposRefreshedAt: null,
    encryptedTokens: null,
    startedAt: FIXED_NOW,
    expiresAt: null,
  };
}

function handleReposSql(
  repos: RepoRecord[],
  sharedUses: SharedUseRow[],
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>>; rowCount: number } {
  if (/^\s*UPDATE\s+lore\.repos\b/i.test(sql)) {
    return updateRepoRows(repos, sql, params);
  }

  return selectRepoRows(repos, sharedUses, sql, params);
}

function updateRepoRows(repos: RepoRecord[], sql: string, params: unknown[]) {
  const targets = matchWhereRepos(repos, params);
  const updated: Array<Record<string, unknown>> = [];

  for (const repo of targets) {
    applyRepoAssignments(repo, sql, params);
    updated.push({ ...repo });
  }

  return { rows: updated, rowCount: updated.length };
}

function applyRepoAssignments(
  repo: RepoRecord,
  sql: string,
  params: unknown[],
): void {
  const setMatch = /\bSET\s+([\s\S]+?)(?:\bWHERE\b|$)/i.exec(sql);

  if (!setMatch) {
    return;
  }

  for (const part of setMatch[1].split(",")) {
    applyAssignment(repo, part, params);
  }
}

function applyAssignment(
  repo: RepoRecord,
  assignment: string,
  params: unknown[],
): void {
  const match = /^\s*([a-z_][a-z0-9_]*)\s*=\s*(.+?)\s*$/i.exec(assignment);

  if (!match) {
    return;
  }

  const column = match[1].toLowerCase();
  const value = resolveColumnExpr(match[2], params);

  assignRepoColumn(repo, column, value);
}

function assignRepoColumn(
  repo: RepoRecord,
  column: string,
  value: unknown,
): void {
  const text = asNullableString(value);

  if (column === "webhook_secret") {
    repo.webhook_secret = text;

    return;
  }

  if (column === "ci_auth_mode") {
    repo.ci_auth_mode = text;

    return;
  }

  if (column.includes("error")) {
    repo.last_error = text;
  }

  repo.extraColumns[column] = value;
}

function asNullableString(value: unknown): string | null {
  return value === null ? null : String(value);
}

function resolveColumnExpr(expr: string, params: unknown[]): unknown {
  const paramMatch = /^\$(\d+)$/.exec(expr);

  if (paramMatch) {
    return params[Number(paramMatch[1]) - 1];
  }

  if (/^null$/i.test(expr)) {
    return null;
  }

  return expr;
}

function selectRepoRows(
  repos: RepoRecord[],
  sharedUses: SharedUseRow[],
  sql: string,
  params: unknown[],
) {
  const matched = matchWhereRepos(repos, params);

  if (sql.includes("id_count")) {
    return {
      rows: matched.map((repo) => ({
        github_id: repo.github_id,
        id_count: repos.filter((other) => other.github_id === repo.github_id)
          .length,
      })),
      rowCount: matched.length,
    };
  }

  if (sql.includes("AS onboarded")) {
    return {
      rows: matched.map(() => ({ onboarded: 1 })),
      rowCount: matched.length,
    };
  }

  return {
    rows: matched.map((repo) => formatSelectedRepoRow(repo, sharedUses)),
    rowCount: matched.length,
  };
}

function formatSelectedRepoRow(
  repo: RepoRecord,
  sharedUses: SharedUseRow[],
): Record<string, unknown> {
  const lastUse = latestUseForRepo(sharedUses, Number(repo.github_id));

  return {
    ...repo,
    ...repo.extraColumns,
    fullName: repo.full_name,
    githubId: repo.github_id,
    ownerId: repo.owner_id,
    defaultBranch: repo.default_branch,
    webhookMoved: repo.webhook_moved,
    workflowMoved: repo.workflow_moved,
    tokenMoved: repo.token_moved,
    lastSharedTokenUseAt: lastUse,
    lastError: repo.last_error,
    last_shared_token_use_at: lastUse,
    last_use_at: lastUse,
    last_used_at: lastUse,
    last_move_error: repo.last_error,
    reconcile_error: repo.last_error,
  };
}

function handleSharedUseSelect(sharedUses: SharedUseRow[]) {
  const latestByRepo = new Map<number, Date>();

  for (const use of sharedUses) {
    if (use.github_repo_id === null) {
      continue;
    }

    const current = latestByRepo.get(use.github_repo_id);

    if (!current || use.used_at > current) {
      latestByRepo.set(use.github_repo_id, use.used_at);
    }
  }

  const rows = [...latestByRepo.entries()].map(([githubRepoId, usedAt]) => ({
    github_repo_id: githubRepoId,
    last_shared_token_use_at: usedAt,
    last_use_at: usedAt,
    last_used_at: usedAt,
    used_at: usedAt,
    max: usedAt,
  }));

  return { rows, rowCount: rows.length };
}

function latestUseForRepo(
  sharedUses: SharedUseRow[],
  githubRepoId: number,
): Date | null {
  const matching = sharedUses.filter(
    (entry) => entry.github_repo_id === githubRepoId,
  );

  if (matching.length === 0) {
    return null;
  }

  return matching.reduce(
    (latest, entry) => (entry.used_at > latest ? entry.used_at : latest),
    matching[0].used_at,
  );
}

function matchWhereRepos(repos: RepoRecord[], params: unknown[]): RepoRecord[] {
  const needles = params
    .filter((param) => param !== null && param !== undefined)
    .map((param) => String(param).toLowerCase());

  if (needles.length === 0) {
    return repos;
  }

  return repos.filter((repo) =>
    [repo.full_name, repo.github_id, repo.id].some((field) =>
      needles.includes(field.toLowerCase()),
    ),
  );
}

function installGithubStub() {
  let variableStatus = 204;
  let patchStatus = 200;

  globalThis.fetch = async (input, init) => {
    const req = await readFetchRequest(input, init);
    const url = new URL(req.url);

    enforceTrue(
      url.hostname === "api.github.com",
      Error,
      `unexpected fetch host ${url.hostname}`,
    );

    return routeGithub(
      req.method,
      decodeURIComponent(url.pathname),
      variableStatus,
      patchStatus,
    );
  };

  return {
    setVariableStatus: (status: number) => {
      variableStatus = status;
    },
    setPatchStatus: (status: number) => {
      patchStatus = status;
    },
  };
}

function routeGithub(
  method: string,
  pathname: string,
  variableStatus: number,
  patchStatus: number,
): Response {
  return (
    routeHookRequest(`${method} ${pathname}`, patchStatus) ??
    routeVariableRequest(pathname, variableStatus) ??
    new Response("not found", { status: 404 })
  );
}

function routeHookRequest(
  target: string,
  patchStatus: number,
): Response | null {
  if (/^GET \/repos\/[^/]+\/[^/]+\/hooks$/.test(target)) {
    return jsonReply([
      {
        id: 11,
        active: true,
        events: ["push"],
        config: { url: WEBHOOK_URL, secret: SHARED_SECRET },
      },
    ]);
  }

  if (/^PATCH \/repos\/[^/]+\/[^/]+\/hooks\/\d+$/.test(target)) {
    return hookPatchReply(patchStatus);
  }

  if (/^[A-Z]+ \/repos\/[^/]+\/[^/]+\/hooks\/\d+\/pings$/.test(target)) {
    return new Response(null, { status: 204 });
  }

  return null;
}

function hookPatchReply(patchStatus: number): Response {
  return patchStatus >= 400
    ? new Response("hook patch failed", { status: patchStatus })
    : jsonReply({ id: 11, active: true }, 200);
}

function routeVariableRequest(
  pathname: string,
  variableStatus: number,
): Response | null {
  if (!/^\/repos\/[^/]+\/[^/]+\/actions\/variables/.test(pathname)) {
    return null;
  }

  return variableStatus >= 400
    ? new Response("variable write failed", { status: variableStatus })
    : new Response(null, { status: variableStatus });
}

async function readFetchRequest(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<{ method: string; url: string }> {
  if (input instanceof Request) {
    return {
      method: (init?.method ?? input.method).toUpperCase(),
      url: input.url,
    };
  }

  return {
    method: (init?.method ?? "GET").toUpperCase(),
    url: String(input),
  };
}

function jsonReply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function configureEnv(): void {
  delete process.env.LORE_DGRAPH_HTTP;
  delete process.env.LORE_REPOSITORY_MOVES;
  delete process.env.LORE_CI_IDENTITY_TOKENS;
  delete process.env.GITHUB_HOST;
  delete process.env.GITHUB_APP_ID;
  delete process.env.GITHUB_APP_PRIVATE_KEY;
  delete process.env.GITHUB_APP_INSTALLATION_ID;
  process.env.LORE_STATION_TOKEN = STATION_TOKEN;
  process.env.LORE_WEBHOOK_URL = WEBHOOK_URL;
  process.env.LORE_WEBHOOK_SECRET = SHARED_SECRET;
  process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  process.env.GITHUB_TOKEN = "ghp_test_repository_moves";
}

function repoRow(
  id: string,
  fullName: string,
  githubId: string,
  overrides: Partial<RepoRecord> = {},
): RepoRecord {
  const [owner, name] = fullName.split("/");

  return {
    id,
    owner,
    name,
    full_name: fullName,
    github_id: githubId,
    owner_id: "42",
    default_branch: "main",
    webhook_secret: null,
    webhook_moved: false,
    workflow_moved: false,
    token_moved: false,
    ci_auth_mode: null,
    last_error: null,
    onboarded_at: "2026-11-22T06:00:00.000Z",
    onboarding_pr_url: null,
    onboarding_pr_merged: true,
    settings: {},
    extraColumns: {},
    ...overrides,
  };
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
