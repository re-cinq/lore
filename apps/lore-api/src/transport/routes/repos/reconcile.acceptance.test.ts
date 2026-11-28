import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { useMirrorOwner } from "@re-cinq/lore-shared/floor/floor-client.js";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { buildServer } from "../../../app/build-server.js";
import { openSecret, sealSecret } from "../../../outbound/secret-cipher.js";
import { REQUIRED_EVENTS } from "../../../work/webhook/webhook-status.js";
import { stationMayReach } from "../../http/station-token.js";

const WEBHOOK_URL = "https://lore-events.example.com/api/events";
const SHARED_SECRET = "shared-webhook-secret";
const STATION_TOKEN = "station-reconcile-token";
const SHARED_ADMIN_TOKEN = "shared-admin-token-for-reconcile";
const ENCRYPTION_KEY = randomBytes(32).toString("hex");
const FIXED_TIMESTAMP = "2026-11-26T04:00:00.000Z";
const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);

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
  onboarded_at: string;
  onboarding_pr_url: string | null;
  onboarding_pr_merged: boolean;
  settings: Record<string, unknown>;
}

interface HookConfig {
  id: number;
  active: boolean;
  events: string[];
  config: { url: string; secret?: string };
}

interface VariableRecord {
  repo: string;
  name: string;
  value: string;
}

interface GithubStubState {
  hookWrites: Array<{ method: string; path: string; secret?: string }>;
  variableWrites: VariableRecord[];
  pings: number[];
  setVariableStatus: (status: number) => void;
  setPatchStatus: (status: number) => void;
}

describe("POST /api/repos/{owner}/{repo}/reconcile and LORE_REPOSITORY_MOVES gate", () => {
  beforeEach(() => {
    configureEnv();
    useMirrorOwner(async () => null);
  });

  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
    setPool(null as never);
    useMirrorOwner(null);
    restoreEnv();
  });

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-242",
  })(
    "refuses reconcile with 503 repository_moves_off and leaves unmigrated webhooks on LORE_WEBHOOK_SECRET while LORE_REPOSITORY_MOVES is not true, with chart default off",
    async () => {
      const existingOwnSecret = sealSecret(
        "existing-own-secret",
        ENCRYPTION_KEY,
      );
      const pending = repoRow("r-pending", "acme/pending", "101", {
        webhook_secret: null,
      });
      const seeded = repoRow("r-seeded", "acme/seeded", "102", {
        webhook_secret: existingOwnSecret,
      });
      const { github, server } = serve([pending, seeded]);
      const whileUnset = await underMoves(undefined, async () => ({
        reconcile: await postReconcile(server, "acme/pending"),
        ensure: await postWebhookEnsure(server, "acme/pending"),
      }));
      const upperReply = await underMoves("TRUE", () =>
        postReconcile(server, "acme/pending"),
      );
      const whileFalse = await underMoves("false", async () => ({
        reconcile: await postReconcile(server, "acme/pending"),
        ensure: await postWebhookEnsure(server, "acme/seeded"),
      }));
      const chartEnv = readChartEnv();

      expect({
        chartDefaultDefined: "LORE_REPOSITORY_MOVES" in chartEnv,
        chartDefaultValue: chartEnv.LORE_REPOSITORY_MOVES,
        unsetReply: statusAndBody(whileUnset.reconcile),
        upperReply: statusAndBody(upperReply),
        falseReply: statusAndBody(whileFalse.reconcile),
        ensurePendingStatus: whileUnset.ensure.statusCode,
        ensureSeededStatus: whileFalse.ensure.statusCode,
        pendingStoredSecret: pending.webhook_secret,
        hookWriteSecrets: github.hookWrites.map((write) => write.secret),
        variableWrites: github.variableWrites,
      }).toEqual({
        chartDefaultDefined: true,
        chartDefaultValue: "",
        unsetReply: { status: 503, body: { error: "repository_moves_off" } },
        upperReply: { status: 503, body: { error: "repository_moves_off" } },
        falseReply: { status: 503, body: { error: "repository_moves_off" } },
        ensurePendingStatus: 200,
        ensureSeededStatus: 200,
        pendingStoredSecret: null,
        hookWriteSecrets: [SHARED_SECRET, "existing-own-secret"],
        variableWrites: [],
      });
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-244",
  })(
    "rotates the webhook via ensureLoreWebhook, sets LORE_CI_AUTH to the install mode, runs steps independently, and retries failed steps when LORE_REPOSITORY_MOVES is true",
    async () => {
      process.env.LORE_REPOSITORY_MOVES = "true";
      delete process.env.LORE_CI_IDENTITY_TOKENS;

      const identityRepo = repoRow("r-id", "acme/id-app", "201");
      const tokenRepo = repoRow("r-tok", "acme/tok-app", "202");
      const hookFailRepo = repoRow("r-hf", "acme/hook-fail", "203");
      const { store, github, server } = serve([
        identityRepo,
        tokenRepo,
        hookFailRepo,
      ]);
      const idApp = await reconcileAcrossVariableFailure(
        server,
        github,
        identityRepo,
      );
      const hookFailed = await reconcileWhileHookPatchFails(server, github);

      process.env.LORE_CI_IDENTITY_TOKENS = "false";
      const tokenReply = await postReconcile(server, "acme/tok-app");
      const idPlaintext = decryptStoredSecret(identityRepo.webhook_secret);

      expect({
        stationAllowed: stationMayReach(
          "POST",
          "/api/repos/{owner}/{repo}/reconcile",
        ),
        varFailed: idApp.varFailed,
        retry: {
          ...statusAndBody(idApp.retryReply),
          mode: identityRepo.ci_auth_mode,
        },
        hookFailed,
        token: {
          ...statusAndBody(tokenReply),
          mode: tokenRepo.ci_auth_mode,
          tokenMoved: tokenRepo.token_moved,
        },
        secretReusedAcrossRetry:
          Boolean(idApp.secretAfterVarFail) &&
          identityRepo.webhook_secret === idApp.secretAfterVarFail,
        sentOwnSecretToHook: github.hookWrites[0]?.secret === idPlaintext,
        pingsSent: github.pings.length,
        workflowMovedUnchanged:
          !identityRepo.workflow_moved && !tokenRepo.workflow_moved,
        tokenInserts: store.tokenInserts,
        variableWrites: github.variableWrites,
      }).toEqual({
        stationAllowed: true,
        varFailed: {
          status: 200,
          webhook: "pending",
          ciAuth: "failed",
          hasError: true,
          modeAfterVarFail: null,
        },
        retry: {
          status: 200,
          body: {
            webhook: "pending",
            ci_auth: "set",
            errors: [],
            shared_token_withdrawn: false,
          },
          mode: "identity",
        },
        hookFailed: {
          status: 200,
          webhook: "failed",
          ciAuth: "set",
          hasError: true,
        },
        token: {
          status: 200,
          body: {
            webhook: "pending",
            ci_auth: "set",
            errors: [],
            shared_token_withdrawn: false,
          },
          mode: "token",
          tokenMoved: false,
        },
        secretReusedAcrossRetry: true,
        sentOwnSecretToHook: true,
        pingsSent: 3,
        workflowMovedUnchanged: true,
        tokenInserts: [],
        variableWrites: [
          { repo: "acme/id-app", name: "LORE_CI_AUTH", value: "identity" },
          { repo: "acme/hook-fail", name: "LORE_CI_AUTH", value: "identity" },
          { repo: "acme/tok-app", name: "LORE_CI_AUTH", value: "token" },
        ],
      });
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-243",
  })(
    "skips steps already completed on the repository row, returns 404 when un-onboarded, and refuses unauthenticated callers with 401",
    async () => {
      process.env.LORE_REPOSITORY_MOVES = "true";
      const sealedMoved = sealSecret("moved-secret", ENCRYPTION_KEY);
      const sealedPending = sealSecret("pending-secret", ENCRYPTION_KEY);
      const fullyMoved = repoRow("r-moved", "acme/moved", "301", {
        webhook_secret: sealedMoved,
        webhook_moved: true,
        ci_auth_mode: "identity",
      });
      const webhookOnlyMoved = repoRow("r-wh", "acme/webhook-done", "302", {
        webhook_secret: sealedMoved,
        webhook_moved: true,
        ci_auth_mode: null,
      });
      const ciOnlyMoved = repoRow("r-ci", "acme/ci-done", "303", {
        webhook_secret: sealedPending,
        webhook_moved: false,
        ci_auth_mode: "token",
      });
      const { store, github, server } = serve([
        fullyMoved,
        webhookOnlyMoved,
        ciOnlyMoved,
      ]);
      const moved = await reconcileCountingUpdates(server, store, "acme/moved");
      const whDoneReply = await postReconcile(server, "acme/webhook-done");
      const ciDoneReply = await postReconcile(server, "acme/ci-done");
      const missingRepoReply = await postReconcile(server, "acme/missing");
      const missingAuthReply = await server.inject({
        method: "POST",
        url: "/api/repos/acme/moved/reconcile",
      });

      expect({
        moved,
        whDone: statusAndBody(whDoneReply),
        ciDone: statusAndBody(ciDoneReply),
        missingRepoStatus: missingRepoReply.statusCode,
        missingAuthStatus: missingAuthReply.statusCode,
        hookWriteSecrets: github.hookWrites.map((write) => write.secret),
        variableWrites: github.variableWrites,
      }).toEqual({
        moved: {
          status: 200,
          body: {
            webhook: "moved",
            ci_auth: "kept",
            errors: [],
            shared_token_withdrawn: false,
          },
          updatesDuringMoved: 0,
        },
        whDone: {
          status: 200,
          body: {
            webhook: "moved",
            ci_auth: "set",
            errors: [],
            shared_token_withdrawn: false,
          },
        },
        ciDone: {
          status: 200,
          body: {
            webhook: "pending",
            ci_auth: "kept",
            errors: [],
            shared_token_withdrawn: false,
          },
        },
        missingRepoStatus: 404,
        missingAuthStatus: 401,
        hookWriteSecrets: ["pending-secret"],
        variableWrites: [
          {
            repo: "acme/webhook-done",
            name: "LORE_CI_AUTH",
            value: "identity",
          },
        ],
      });
    },
  );
});

describe("POST /api/repos/{owner}/{repo}/reconcile refusals write nothing", () => {
  beforeEach(() => {
    configureEnv();
    process.env.LORE_REPOSITORY_MOVES = "true";
    useMirrorOwner(async () => null);
  });

  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
    setPool(null as never);
    useMirrorOwner(null);
    restoreEnv();
  });

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-531",
  })(
    "answers shared_token_withdrawn false while lore-api's environment holds LORE_INGEST_TOKEN and true once it holds none or an empty one, to the stations token",
    async () => {
      const { server } = serve([
        repoRow("r-moved", "acme/moved", "100", {
          webhook_secret: sealSecret("moved-secret", ENCRYPTION_KEY),
          webhook_moved: true,
          ci_auth_mode: "identity",
        }),
      ]);
      const held = await withdrawnAnswer(server);

      process.env.LORE_INGEST_TOKEN = "";
      const empty = await withdrawnAnswer(server);

      delete process.env.LORE_INGEST_TOKEN;
      const unset = await withdrawnAnswer(server);

      expect({ held, empty, unset }).toEqual({
        held: { status: 200, withdrawn: false },
        empty: { status: 200, withdrawn: true },
        unset: { status: 200, withdrawn: true },
      });
    },
  );

  it("refuses a caller with a made-up credential with 401, writing no row and sending GitHub nothing", async () => {
    const app = repoRow("r-app", "acme/app", "401");
    const store = createStore([app]);
    const github = installGithubStub(store.repos, [loreHook(7, SHARED_SECRET)]);
    const server = buildServer(() => store.pool);

    const reply = await server.inject({
      method: "POST",
      url: "/api/repos/acme/app/reconcile",
      headers: { authorization: "Bearer made-up-reconcile-token" },
    });

    expect({
      status: reply.statusCode,
      updates: store.updates,
      hookWrites: github.hookWrites,
      pings: github.pings,
      variableWrites: github.variableWrites,
      storedSecret: app.webhook_secret,
      mode: app.ci_auth_mode,
    }).toEqual({
      status: 401,
      updates: [],
      hookWrites: [],
      pings: [],
      variableWrites: [],
      storedSecret: null,
      mode: null,
    });
  });

  it("refuses a real service token that holds write but not admin with 403, writing no row and sending GitHub nothing", async () => {
    const app = repoRow("r-app", "acme/app", "402");
    const store = createStore([app]);
    const github = installGithubStub(store.repos, [loreHook(7, SHARED_SECRET)]);
    const server = buildServer(() => store.pool);
    const answerSql = store.pool.query.bind(store.pool);

    (store.pool as unknown as { query: unknown }).query = (
      sql: unknown,
      params: unknown[] = [],
    ) =>
      String(sql).includes("UPDATE pipeline.api_tokens SET last_used")
        ? Promise.resolve({
            rows: [
              {
                id: "tok-write",
                scopes: ["write"],
                kind: "service",
                login: null,
                github_id: null,
                repos: null,
                startedAt: new Date(FIXED_TIMESTAMP),
                expiresAt: null,
              },
            ],
            rowCount: 1,
          })
        : answerSql(sql as string, params);

    const reply = await server.inject({
      method: "POST",
      url: "/api/repos/acme/app/reconcile",
      headers: { authorization: "Bearer lore_write_only_service_token" },
    });

    expect({
      status: reply.statusCode,
      updates: store.updates,
      hookWrites: github.hookWrites,
      pings: github.pings,
      variableWrites: github.variableWrites,
      storedSecret: app.webhook_secret,
      mode: app.ci_auth_mode,
    }).toEqual({
      status: 403,
      updates: [],
      hookWrites: [],
      pings: [],
      variableWrites: [],
      storedSecret: null,
      mode: null,
    });
  });
});

type Server = ReturnType<typeof buildServer>;
type Reply = { statusCode: number; result?: unknown };

function serve(rows: RepoRecord[]) {
  const store = createStore(rows);
  const github = installGithubStub(store.repos, [loreHook(7, SHARED_SECRET)]);
  const server = buildServer(() => store.pool);

  return { store, github, server };
}

function underMoves<T>(
  moves: string | undefined,
  act: () => Promise<T>,
): Promise<T> {
  if (moves === undefined) {
    delete process.env.LORE_REPOSITORY_MOVES;
  }

  if (moves !== undefined) {
    process.env.LORE_REPOSITORY_MOVES = moves;
  }

  return act();
}

async function withdrawnAnswer(server: Server) {
  const reply = await underMoves("true", () =>
    postReconcile(server, "acme/moved"),
  );
  const body = reply.result as { shared_token_withdrawn?: unknown };

  return { status: reply.statusCode, withdrawn: body.shared_token_withdrawn };
}

async function reconcileAcrossVariableFailure(
  server: Server,
  github: GithubStubState,
  repo: RepoRecord,
) {
  github.setVariableStatus(403);
  const varFailedReply = await postReconcile(server, repo.full_name);
  const secretAfterVarFail = repo.webhook_secret;
  const varFailed = {
    ...stepsOf(varFailedReply),
    modeAfterVarFail: repo.ci_auth_mode,
  };

  github.setVariableStatus(204);
  const retryReply = await postReconcile(server, repo.full_name);

  return { varFailed, secretAfterVarFail, retryReply };
}

async function reconcileWhileHookPatchFails(
  server: Server,
  github: GithubStubState,
) {
  github.setPatchStatus(403);
  const reply = await postReconcile(server, "acme/hook-fail");

  github.setPatchStatus(200);

  return stepsOf(reply);
}

async function reconcileCountingUpdates(
  server: Server,
  store: { updates: string[] },
  repo: string,
) {
  const updatesBefore = store.updates.length;
  const reply = await postReconcile(server, repo);

  return {
    ...statusAndBody(reply),
    updatesDuringMoved: store.updates.length - updatesBefore,
  };
}

function statusAndBody(reply: Reply) {
  return { status: reply.statusCode, body: reply.result };
}

function stepsOf(reply: Reply) {
  const body = (reply.result ?? {}) as {
    webhook?: string;
    ci_auth?: string;
    errors?: string[];
  };

  return {
    status: reply.statusCode,
    webhook: body.webhook,
    ciAuth: body.ci_auth,
    hasError: (body.errors?.length ?? 0) > 0,
  };
}

function readChartEnv(): Record<string, unknown> {
  const raw = readFileSync(
    path.join(REPO_ROOT, "deploy/chart/charts/lore-api-helm/values.yaml"),
    "utf8",
  );
  const parsed = parse(raw) as { env?: Record<string, unknown> };

  return parsed.env ?? {};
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
  process.env.LORE_INGEST_TOKEN = SHARED_ADMIN_TOKEN;
  process.env.LORE_WEBHOOK_URL = WEBHOOK_URL;
  process.env.LORE_WEBHOOK_SECRET = SHARED_SECRET;
  process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  process.env.GITHUB_TOKEN = "ghp_test_reconcile";
}

function restoreEnv(): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) {
      delete process.env[key];
    }
  }

  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value !== undefined) {
      process.env[key] = value;
    }
  }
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
    onboarded_at: FIXED_TIMESTAMP,
    onboarding_pr_url: null,
    onboarding_pr_merged: true,
    settings: {},
    ...overrides,
  };
}

function loreHook(id: number, secret: string): HookConfig {
  return {
    id,
    active: true,
    events: [...REQUIRED_EVENTS],
    config: { url: WEBHOOK_URL, secret },
  };
}

function decryptStoredSecret(sealed: string | null): string {
  return sealed ? openSecret(sealed, ENCRYPTION_KEY, "webhook secret") : "";
}

function postReconcile(server: ReturnType<typeof buildServer>, repo: string) {
  return server.inject({
    method: "POST",
    url: `/api/repos/${repo}/reconcile`,
    headers: { authorization: `Bearer ${STATION_TOKEN}` },
  });
}

function postWebhookEnsure(
  server: ReturnType<typeof buildServer>,
  repo: string,
) {
  return server.inject({
    method: "POST",
    url: `/api/repos/${repo}/webhook/ensure`,
    headers: { authorization: `Bearer ${STATION_TOKEN}` },
  });
}

function createStore(initialRepos: RepoRecord[]) {
  const repos = [...initialRepos];
  const updates: string[] = [];
  const tokenInserts: unknown[][] = [];
  const query = (sql: unknown, params: unknown[] = []) =>
    Promise.resolve(
      runSql({ repos, updates, tokenInserts }, String(sql), params),
    );
  const pool = {
    query,
    connect: () => Promise.resolve({ query, release: () => {} }),
  } as unknown as Pool;

  setPool(pool);

  return { pool, repos, updates, tokenInserts };
}

const TX_STATEMENTS = new Set(["BEGIN", "COMMIT", "ROLLBACK"]);

function runSql(
  state: {
    repos: RepoRecord[];
    updates: string[];
    tokenInserts: unknown[][];
  },
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>>; rowCount: number } {
  const trimmed = sql.trim().toUpperCase();

  if (TX_STATEMENTS.has(trimmed) || sql.includes("pg_advisory_xact_lock")) {
    return { rows: [], rowCount: 0 };
  }

  if (sql.includes("INSERT INTO pipeline.api_tokens")) {
    state.tokenInserts.push(params);

    return { rows: [{ id: "tok-1" }], rowCount: 1 };
  }

  if (sql.includes("lore.repos")) {
    return handleReposSql(state.repos, state.updates, sql, params);
  }

  return { rows: [], rowCount: 0 };
}

function handleReposSql(
  repos: RepoRecord[],
  updates: string[],
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>>; rowCount: number } {
  if (/^\s*UPDATE\s+lore\.repos\b/i.test(sql)) {
    updates.push(sql);

    return updateRepoRows(repos, sql, params);
  }

  return selectRepoRows(repos, sql, params);
}

function updateRepoRows(repos: RepoRecord[], sql: string, params: unknown[]) {
  const targets = matchWhereRepos(repos, sql, params);
  const updated: Array<Record<string, unknown>> = [];

  for (const repo of targets) {
    if (skipsImmutableColumn(repo, sql)) {
      continue;
    }
    applySecretUpdate(repo, sql, params);
    applyCiAuthModeUpdate(repo, sql, params);
    updated.push({ ...repo });
  }

  return { rows: updated, rowCount: updated.length };
}

function skipsImmutableColumn(repo: RepoRecord, sql: string): boolean {
  const requiresNullSecret =
    /WHERE[\s\S]*\bwebhook_secret\s+IS\s+NULL\b/i.test(sql) &&
    repo.webhook_secret !== null;
  const requiresNullMode =
    /WHERE[\s\S]*\bci_auth_mode\s+IS\s+NULL\b/i.test(sql) &&
    repo.ci_auth_mode !== null;

  return requiresNullSecret || requiresNullMode;
}

function applySecretUpdate(
  repo: RepoRecord,
  sql: string,
  params: unknown[],
): void {
  const directSecret = /webhook_secret\s*=\s*\$(\d+)/i.exec(sql);

  if (directSecret) {
    const secret = params[Number(directSecret[1]) - 1];

    repo.webhook_secret = secret === null ? null : String(secret);
  }
}

function applyCiAuthModeUpdate(
  repo: RepoRecord,
  sql: string,
  params: unknown[],
): void {
  const modeMatch = /ci_auth_mode\s*=\s*\$(\d+)/i.exec(sql);

  if (modeMatch) {
    const mode = params[Number(modeMatch[1]) - 1];

    repo.ci_auth_mode = mode === null ? null : String(mode);
  }
}

function selectRepoRows(repos: RepoRecord[], sql: string, params: unknown[]) {
  const matched = matchWhereRepos(repos, sql, params);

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
    rows: matched.map((repo) => ({
      ...repo,
      fullName: repo.full_name,
      githubId: repo.github_id,
      ownerId: repo.owner_id,
      defaultBranch: repo.default_branch,
    })),
    rowCount: matched.length,
  };
}

function matchWhereRepos(
  repos: RepoRecord[],
  sql: string,
  params: unknown[],
): RepoRecord[] {
  const paramStrings = params
    .filter((param) => param !== null && param !== undefined)
    .map((param) => String(param).toLowerCase());

  if (paramStrings.length === 0) {
    return /\bwhere\b/i.test(sql)
      ? repos.filter((repo) => !repo.webhook_moved)
      : repos;
  }

  return repos.filter((repo) =>
    [repo.full_name, repo.github_id, repo.id].some((field) =>
      paramStrings.includes(field.toLowerCase()),
    ),
  );
}

function installGithubStub(
  repos: RepoRecord[],
  initialHooks: HookConfig[],
): GithubStubState {
  const hooks = [...initialHooks];
  const hookWrites: Array<{ method: string; path: string; secret?: string }> =
    [];
  const variableWrites: VariableRecord[] = [];
  const pings: number[] = [];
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

    return routeGithubRequest({
      method: req.method,
      pathname: decodeURIComponent(url.pathname),
      bodyText: req.bodyText,
      repos,
      hooks,
      hookWrites,
      variableWrites,
      pings,
      variableStatus,
      patchStatus,
    });
  };

  return {
    hookWrites,
    variableWrites,
    pings,
    setVariableStatus: (status: number) => {
      variableStatus = status;
    },
    setPatchStatus: (status: number) => {
      patchStatus = status;
    },
  };
}

interface GithubRouteContext {
  method: string;
  pathname: string;
  bodyText: string;
  repos: RepoRecord[];
  hooks: HookConfig[];
  hookWrites: Array<{ method: string; path: string; secret?: string }>;
  variableWrites: VariableRecord[];
  pings: number[];
  variableStatus: number;
  patchStatus: number;
}

function routeGithubRequest(ctx: GithubRouteContext): Response {
  const hookReply =
    handleHooksListOrCreate(ctx) ?? handleHookPatch(ctx) ?? handleHookPing(ctx);

  if (hookReply) {
    return hookReply;
  }

  return handleVariableWrite(ctx) ?? new Response("not found", { status: 404 });
}

function handleHooksListOrCreate(ctx: GithubRouteContext): Response | null {
  const match = /^\/repos\/([^/]+\/[^/]+)\/hooks$/.exec(ctx.pathname);

  if (!match) {
    return null;
  }

  if (ctx.method === "GET") {
    return jsonReply(ctx.hooks);
  }

  if (ctx.method !== "POST") {
    return null;
  }
  const payload = parseHookBody(ctx.bodyText);
  const created: HookConfig = {
    id: 88,
    active: true,
    events: payload.events ?? [...REQUIRED_EVENTS],
    config: { url: payload.url ?? WEBHOOK_URL, secret: payload.secret },
  };

  ctx.hookWrites.push({
    method: "POST",
    path: ctx.pathname,
    secret: payload.secret,
  });
  ctx.hooks.push(created);

  return jsonReply(created, 201);
}

function handleHookPatch(ctx: GithubRouteContext): Response | null {
  const match = /^\/repos\/([^/]+\/[^/]+)\/hooks\/(\d+)$/.exec(ctx.pathname);

  if (!match || ctx.method !== "PATCH") {
    return null;
  }

  if (ctx.patchStatus >= 400) {
    return new Response("hook patch failed", { status: ctx.patchStatus });
  }

  const hookId = Number(match[2]);
  const payload = parseHookBody(ctx.bodyText);

  ctx.hookWrites.push({
    method: "PATCH",
    path: ctx.pathname,
    secret: payload.secret,
  });
  const target = ctx.hooks.find((hook) => hook.id === hookId);

  if (target) {
    patchHook(target, payload);
  }

  return jsonReply(target ?? { id: hookId, active: true }, 200);
}

function patchHook(
  target: HookConfig,
  payload: ReturnType<typeof parseHookBody>,
): void {
  target.config = {
    url: payload.url ?? target.config.url,
    secret: payload.secret,
  };
  target.events = payload.events ?? target.events;
}

function handleHookPing(ctx: GithubRouteContext): Response | null {
  const match = /^\/repos\/([^/]+\/[^/]+)\/hooks\/(\d+)\/pings$/.exec(
    ctx.pathname,
  );

  if (!match || ctx.method !== "POST") {
    return null;
  }

  ctx.pings.push(Number(match[2]));

  return new Response(null, { status: 204 });
}

function handleVariableWrite(ctx: GithubRouteContext): Response | null {
  const patchMatch =
    /^\/repos\/([^/]+\/[^/]+)\/actions\/variables\/([^/]+)$/.exec(ctx.pathname);

  if (patchMatch && ctx.method === "PATCH") {
    return applyVariableWrite(
      ctx,
      patchMatch[1],
      patchMatch[2],
      parseVariableValue(ctx.bodyText),
    );
  }

  const createMatch = /^\/repos\/([^/]+\/[^/]+)\/actions\/variables$/.exec(
    ctx.pathname,
  );

  if (createMatch && ctx.method === "POST") {
    const parsed = JSON.parse(ctx.bodyText) as {
      name: string;
      value: string;
    };

    return applyVariableWrite(ctx, createMatch[1], parsed.name, parsed.value);
  }

  return null;
}

function applyVariableWrite(
  ctx: GithubRouteContext,
  repo: string,
  name: string,
  value: string,
): Response {
  if (ctx.variableStatus >= 400) {
    return new Response("variable write failed", {
      status: ctx.variableStatus,
    });
  }

  ctx.variableWrites.push({ repo, name, value });

  return new Response(null, { status: ctx.variableStatus });
}

function parseVariableValue(bodyText: string): string {
  const parsed = JSON.parse(bodyText) as { value?: string };

  return parsed.value ?? "";
}

function parseHookBody(bodyText: string): {
  url?: string;
  secret?: string;
  events?: string[];
} {
  if (!bodyText) {
    return {};
  }

  const raw = JSON.parse(bodyText) as {
    config?: { url?: string; secret?: string };
    events?: string[];
  };

  return {
    url: raw.config?.url,
    secret: raw.config?.secret,
    events: raw.events,
  };
}

async function readFetchRequest(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<{ method: string; url: string; bodyText: string }> {
  if (input instanceof Request) {
    return {
      method: methodOf(init, input.method),
      url: input.url,
      bodyText: await input.clone().text(),
    };
  }

  return {
    method: methodOf(init, "GET"),
    url: String(input),
    bodyText: typeof init?.body === "string" ? init.body : "",
  };
}

function methodOf(init: RequestInit | undefined, fallback: string): string {
  return (init?.method ?? fallback).toUpperCase();
}

function jsonReply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
