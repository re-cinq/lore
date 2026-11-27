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
const STATION_TOKEN = "lore_station_service_token";
const WEBHOOK_URL = "https://lore-events.example.com/api/events";
const SHARED_SECRET = "shared-webhook-secret-for-test";
const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const FIXED_NOW = new Date("2026-11-26T12:00:00.000Z");
const WORKFLOW_ERROR = "workflow: branch creation failed (500)";
const TOKEN_ERROR = "token: secret write refused (500)";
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

describe("repository-moves last_error isolation across reconcile steps (FR-368)", () => {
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
    spec: "specs/machine-callers-own-credentials/spec.md#FR-368",
  })(
    "preserves a stations workflow or token error across a clean reconcile pass where those steps did not run, clears a reconcile error when reconcile succeeds, and reports last_error in GET /api/admin/repository-moves",
    async () => {
      process.env.LORE_REPOSITORY_MOVES = "true";
      const { server, github } = serveMoves([
        repoRow("r-wf", "acme/workflow-err", "501", {
          webhook_secret: sealSecret("wf-secret", ENCRYPTION_KEY),
          webhook_moved: false,
          ci_auth_mode: null,
          workflow_moved: false,
          last_error: WORKFLOW_ERROR,
        }),
        repoRow("r-tok", "acme/token-err", "502", {
          webhook_secret: sealSecret("tok-secret", ENCRYPTION_KEY),
          webhook_moved: false,
          ci_auth_mode: null,
          token_moved: false,
          last_error: TOKEN_ERROR,
        }),
        repoRow("r-wh", "acme/webhook-err", "503", {
          webhook_secret: sealSecret("wh-secret", ENCRYPTION_KEY),
          webhook_moved: false,
          ci_auth_mode: "identity",
          workflow_moved: false,
          last_error: "webhook: app_no_webhook_permission",
        }),
      ]);

      const wfReconcile = await postReconcile(server, "acme/workflow-err");
      const tokReconcile = await postReconcile(server, "acme/token-err");
      const whReconcile = await postReconcile(server, "acme/webhook-err");
      const afterCleanReconcile = await getRepositoryMoves(server);

      expect({
        wfReconcileStatus: wfReconcile.statusCode,
        tokReconcileStatus: tokReconcile.statusCode,
        whReconcileStatus: whReconcile.statusCode,
        workflowError: errorForRepo(afterCleanReconcile, 501),
        tokenError: errorForRepo(afterCleanReconcile, 502),
        webhookError: errorForRepo(afterCleanReconcile, 503),
      }).toEqual({
        wfReconcileStatus: 200,
        tokReconcileStatus: 200,
        whReconcileStatus: 200,
        workflowError: WORKFLOW_ERROR,
        tokenError: TOKEN_ERROR,
        webhookError: null,
      });

      github.setPatchStatus(403);
      const wfFailReconcile = await postReconcile(server, "acme/workflow-err");
      const afterFailedReconcile = await getRepositoryMoves(server);
      const replacedError = errorForRepo(afterFailedReconcile, 501);

      expect({
        wfFailStatus: wfFailReconcile.statusCode,
        replacedWithWebhookError: Boolean(
          replacedError &&
          replacedError !== WORKFLOW_ERROR &&
          replacedError.includes("webhook"),
        ),
      }).toEqual({
        wfFailStatus: 200,
        replacedWithWebhookError: true,
      });
    },
  );
});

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

function serveMoves(repos: RepoRecord[]) {
  const store = createStore(repos);
  const github = installGithubStub();
  const server = buildServer(() => store.pool);

  return { store, github, server };
}

function createStore(initialRepos: RepoRecord[]) {
  const repos = [...initialRepos];
  const adminHash = sha256(ADMIN_TOKEN);
  const query = (sql: unknown, params: unknown[] = []) =>
    Promise.resolve(runSql({ repos, adminHash }, String(sql), params));
  const pool = {
    query,
    connect: () => Promise.resolve({ query, release: () => {} }),
  } as unknown as Pool;

  setPool(pool);

  return { pool, repos };
}

function runSql(
  state: { repos: RepoRecord[]; adminHash: string },
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>>; rowCount: number } {
  if (isNoopSql(sql)) {
    return { rows: [], rowCount: 0 };
  }

  if (sql.includes("pipeline.api_tokens")) {
    return handleApiTokenQuery(state.adminHash, params);
  }

  if (sql.includes("lore.repos")) {
    return handleReposSql(state.repos, sql, params);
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
  params: unknown[],
): { rows: Array<Record<string, unknown>>; rowCount: number } {
  const hash = String(params[0] ?? "");

  if (hash === adminHash) {
    return { rows: [tokenRow("tok-admin", ["admin"])], rowCount: 1 };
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
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>>; rowCount: number } {
  if (/^\s*UPDATE\s+lore\.repos\b/i.test(sql)) {
    return updateRepoRows(repos, sql, params);
  }

  return selectRepoRows(repos, params);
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
  const text = value === null ? null : String(value);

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

function selectRepoRows(repos: RepoRecord[], params: unknown[]) {
  const matched = matchWhereRepos(repos, params);

  return {
    rows: matched.map((repo) => ({
      ...repo,
      ...repo.extraColumns,
      fullName: repo.full_name,
      githubId: repo.github_id,
      ownerId: repo.owner_id,
      defaultBranch: repo.default_branch,
      webhookMoved: repo.webhook_moved,
      workflowMoved: repo.workflow_moved,
      tokenMoved: repo.token_moved,
      lastSharedTokenUseAt: null,
      lastError: repo.last_error,
    })),
    rowCount: matched.length,
  };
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
      patchStatus,
    );
  };

  return {
    setPatchStatus: (status: number) => {
      patchStatus = status;
    },
  };
}

function routeGithub(
  method: string,
  pathname: string,
  patchStatus: number,
): Response {
  return (
    routeHookRequest(`${method} ${pathname}`, patchStatus) ??
    routeVariableRequest(pathname) ??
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
    return patchStatus >= 400
      ? new Response("hook patch failed", { status: patchStatus })
      : jsonReply({ id: 11, active: true }, 200);
  }

  if (/^[A-Z]+ \/repos\/[^/]+\/[^/]+\/hooks\/\d+\/pings$/.test(target)) {
    return new Response(null, { status: 204 });
  }

  return null;
}

function routeVariableRequest(pathname: string): Response | null {
  return /^\/repos\/[^/]+\/[^/]+\/actions\/variables/.test(pathname)
    ? new Response(null, { status: 204 })
    : null;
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
