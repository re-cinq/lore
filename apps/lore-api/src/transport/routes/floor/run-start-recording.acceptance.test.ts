import { randomBytes, randomUUID } from "node:crypto";
import { upgradedStations } from "../../../work/repo/stations-ready.fixtures.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { useMirrorOwner } from "@re-cinq/lore-shared/floor/floor-client.js";
import { buildServer } from "../../../app/build-server.js";

const API_URL = "https://lore-api.example.com";
const UI_URL = "https://lore-ui.example.com";
const WEBHOOK_URL = "https://lore-events.example.com/api/events";
const WEBHOOK_SECRET = "webhook-hmac-secret";
const FLOOR_URL = "https://floor.example.com";
const GITHUB_ORG = "acme";
const INSTALLATION_ID = "42";
const APP_TOKEN = "ghs_test_installation";
const USER_ACCESS_TOKEN = "ghu_person_onboard_access";
const USER_REFRESH_TOKEN = "ghr_person_onboard_refresh";
const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const REPO_SECRET_PUBLIC_KEY = randomBytes(32).toString("base64");
const BASE_NOW_MS = new Date("2026-11-25T10:00:00.000Z").getTime();

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

let nowMs = BASE_NOW_MS;

interface PoolState {
  repos: Array<Record<string, unknown>>;
  apiTokens: Array<Record<string, unknown>>;
  sessionTokens: Array<Record<string, unknown>>;
  handoffs: Map<string, Record<string, unknown>>;
  runStarts: Array<Record<string, unknown>>;
}

describe("Person-started runs record starter and repository (FR-080, FR-160, FR-215)", () => {
  beforeEach(() => {
    nowMs += 600_000;
    vi.useFakeTimers({ now: nowMs, toFake: ["Date"] });
    configureEnv();
    useMirrorOwner(async () => null);
  });

  afterEach(() => {
    useMirrorOwner(null);
    vi.useRealTimers();
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
    setPool(null as never);
  });

  it("passes started_by person:<github_id> and records start_kind, actor_github_id, and github_repo_id when a signed-in person starts onboarding", async () => {
    const state: PoolState = {
      repos: [],
      apiTokens: [],
      sessionTokens: [],
      handoffs: new Map(),
      runStarts: [],
    };
    const floorStarts: Array<Record<string, unknown>> = [];
    const pool = createFakePool(state);

    setPool(pool as never);
    globalThis.fetch = createFetchStub(floorStarts);
    const server = buildServer(() => pool as never);
    const token = await signIn(server);

    const response = await server.inject({
      method: "POST",
      url: "/api/onboard",
      headers: { authorization: `Bearer ${token}` },
      payload: { repo: "acme/new-repo" },
    });

    expect({
      statusCode: response.statusCode,
      startedByItem: (
        floorStarts[0]?.startItems as Record<string, unknown> | undefined
      )?.started_by,
      runStarts: state.runStarts,
    }).toEqual({
      statusCode: 200,
      startedByItem: { kind: "value", ref: "person:123", by: "lore" },
      runStarts: [
        {
          runId: "run-onboard-1",
          startKind: "person",
          actorGithubId: "123",
          githubRepoId: "2002",
        },
      ],
    });
  });
});

function configureEnv(): void {
  process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  process.env.LORE_INGEST_URL = API_URL;
  process.env.LORE_API_URL = API_URL;
  process.env.LORE_UI_URL = UI_URL;
  process.env.LORE_WEBHOOK_URL = WEBHOOK_URL;
  process.env.LORE_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.FLOOR_API_URL = FLOOR_URL;
  process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
  process.env.GITHUB_APP_CLIENT_ID = "Iv1.testclient";
  process.env.GITHUB_APP_CLIENT_SECRET = "app-client-secret";
  process.env.GITHUB_APP_INSTALLATION_ID = INSTALLATION_ID;
  process.env.GITHUB_ORG = GITHUB_ORG;
  process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  process.env.GITHUB_TOKEN = APP_TOKEN;
}

async function signIn(server: ReturnType<typeof buildServer>): Promise<string> {
  const loginRes = await server.inject({
    method: "GET",
    url: `/api/auth/login?return=${encodeURIComponent(`${UI_URL}/inbox`)}`,
  });
  const authorizeUrl = new URL(String(loginRes.headers.location));
  const state = authorizeUrl.searchParams.get("state") ?? "";
  const callbackRes = await server.inject({
    method: "GET",
    url: `/api/auth/callback?code=gh-code&state=${encodeURIComponent(state)}`,
  });
  const redirectUrl = new URL(String(callbackRes.headers.location));
  const code = redirectUrl.searchParams.get("code") ?? "";
  const redeemRes = await server.inject({
    method: "POST",
    url: "/api/auth/redeem",
    payload: { code },
  });

  return (redeemRes.result as { token: string }).token;
}

function createFetchStub(
  floorStarts: Array<Record<string, unknown>>,
): typeof fetch {
  return async (input, init) => {
    const req = await resolveFetchRequest(input, init);
    const url = new URL(req.url);

    if (
      url.hostname === "github.com" &&
      url.pathname === "/login/oauth/access_token"
    ) {
      return jsonResponse({
        access_token: USER_ACCESS_TOKEN,
        token_type: "bearer",
        expires_in: 28_800,
        refresh_token: USER_REFRESH_TOKEN,
        refresh_token_expires_in: 15_811_200,
      });
    }

    if (url.hostname === "api.github.com") {
      return handleGithubApiFetch(url, req.method);
    }

    if (url.hostname === "floor.example.com") {
      return handleFloorFetch(url, req.bodyText, floorStarts);
    }

    return new Response("not found", { status: 404 });
  };
}

async function resolveFetchRequest(
  input: string | URL | Request,
  init: RequestInit | undefined,
): Promise<{ url: string; method: string; bodyText: string }> {
  if (input instanceof Request) {
    return resolveRequestInstance(input, init);
  }

  return {
    url: input.toString(),
    method: (init?.method ?? "GET").toUpperCase(),
    bodyText: typeof init?.body === "string" ? init.body : "",
  };
}

async function resolveRequestInstance(
  request: Request,
  init: RequestInit | undefined,
): Promise<{ url: string; method: string; bodyText: string }> {
  return {
    url: request.url,
    method: (init?.method ?? request.method).toUpperCase(),
    bodyText: await request.clone().text(),
  };
}

function handleGithubApiFetch(url: URL, method: string): Response {
  const identityReply = handleIdentityFetch(url);

  if (identityReply) {
    return identityReply;
  }

  const key = `${method} ${decodeURIComponent(url.pathname)}`;

  if (/^GET \/repos\/[^/]+\/[^/]+$/.test(key)) {
    return jsonResponse({
      id: 2002,
      name: "new-repo",
      full_name: "acme/new-repo",
      owner: { id: 2001, login: "acme" },
      default_branch: "main",
    });
  }

  return handleRepoOnboardGithub(key);
}

function handleIdentityFetch(url: URL): Response | null {
  if (url.pathname === "/user") {
    return jsonResponse({
      id: 123,
      login: "ada",
      name: "Ada",
      avatar_url: "https://avatars.example/ada.png",
    });
  }

  if (
    url.pathname === `/orgs/${GITHUB_ORG}/memberships/ada` ||
    url.pathname === `/user/memberships/orgs/${GITHUB_ORG}`
  ) {
    return jsonResponse({ state: "active", role: "member" });
  }

  if (url.pathname === `/user/installations/${INSTALLATION_ID}/repositories`) {
    return jsonResponse({
      total_count: 1,
      repositories: [
        {
          id: 2002,
          full_name: "acme/new-repo",
          name: "new-repo",
          owner: { id: 2001, login: "acme" },
        },
      ],
    });
  }

  if (
    /^\/repos\/[^/]+\/[^/]+\/collaborators\/[^/]+\/permission$/.test(
      url.pathname,
    )
  ) {
    return jsonResponse({ permission: "admin" });
  }

  return null;
}

function handleRepoOnboardGithub(key: string): Response {
  const gitOrSecret = handleGitAndSecretRoutes(key);

  if (gitOrSecret) {
    return gitOrSecret;
  }

  return handleWebhookRoutes(key);
}

function handleGitAndSecretRoutes(key: string): Response | null {
  if (/^GET \/repos\/[^/]+\/[^/]+\/git\/ref\/heads\/main$/.test(key)) {
    return jsonResponse({ object: { sha: "abc123" } });
  }

  if (/^POST \/repos\/[^/]+\/[^/]+\/git\/refs$/.test(key)) {
    return jsonResponse({ ref: "refs/heads/lore/onboard/task-1" }, 201);
  }

  if (/^GET \/repos\/[^/]+\/[^/]+\/actions\/secrets\/public-key$/.test(key)) {
    return jsonResponse({ key_id: "key-1", key: REPO_SECRET_PUBLIC_KEY });
  }

  return handleSecretAndVarWrites(key);
}

function handleSecretAndVarWrites(key: string): Response | null {
  if (/^PUT \/repos\/[^/]+\/[^/]+\/actions\/secrets\/[^/]+$/.test(key)) {
    return new Response(null, { status: 204 });
  }

  if (/^PATCH \/repos\/[^/]+\/[^/]+\/actions\/variables\/[^/]+$/.test(key)) {
    return new Response("not found", { status: 404 });
  }

  if (/^POST \/repos\/[^/]+\/[^/]+\/actions\/variables$/.test(key)) {
    return new Response(null, { status: 201 });
  }

  return null;
}

function handleWebhookRoutes(key: string): Response {
  if (/^GET \/repos\/[^/]+\/[^/]+\/hooks$/.test(key)) {
    return jsonResponse([]);
  }

  if (/^POST \/repos\/[^/]+\/[^/]+\/hooks$/.test(key)) {
    return jsonResponse({ id: 77, active: true }, 201);
  }

  if (/^POST \/repos\/[^/]+\/[^/]+\/hooks\/\d+\/pings$/.test(key)) {
    return new Response(null, { status: 204 });
  }

  return new Response("not found", { status: 404 });
}

function handleFloorFetch(
  url: URL,
  bodyText: string,
  floorStarts: Array<Record<string, unknown>>,
): Response {
  if (url.pathname === "/blobs") {
    return jsonResponse({ hash: `sha256-${"a".repeat(64)}` }, 201);
  }

  if (url.pathname === "/assembly-lines/onboard/start") {
    floorStarts.push(JSON.parse(bodyText) as Record<string, unknown>);

    return jsonResponse({ run: { id: "run-onboard-1" }, joined: false }, 201);
  }

  return new Response("not found", { status: 404 });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createFakePool(state: PoolState) {
  const pool = makePool();
  const tx = { active: false, staged: clonePoolState(state) };

  pool.connect.mockImplementation(async () => ({
    query: (rawSql: string, params: unknown[] = []) =>
      runTxQuery(tx, state, String(rawSql), params),
    release: vi.fn(),
  }));

  pool.query.mockImplementation((rawSql: string, params: unknown[] = []) =>
    executePoolSql(state, String(rawSql), params),
  );

  return pool;
}

function runTxQuery(
  tx: { active: boolean; staged: PoolState },
  committed: PoolState,
  rawSql: string,
  params: unknown[],
) {
  const stations = upgradedStations(rawSql);

  if (stations) {
    return stations;
  }
  const trimmed = rawSql.trim();

  if (trimmed === "BEGIN") {
    tx.active = true;
    tx.staged = clonePoolState(committed);

    return { rows: [] };
  }

  if (trimmed === "COMMIT") {
    tx.active = false;
    copyMutableArrays(committed, tx.staged);

    return { rows: [] };
  }

  if (trimmed === "ROLLBACK") {
    tx.active = false;

    return { rows: [] };
  }

  return executePoolSql(tx.active ? tx.staged : committed, rawSql, params);
}

function clonePoolState(source: PoolState): PoolState {
  return {
    repos: source.repos.map((row) => ({ ...row })),
    apiTokens: source.apiTokens.map((row) => ({ ...row })),
    sessionTokens: source.sessionTokens.map((row) => ({ ...row })),
    handoffs: new Map(
      [...source.handoffs.entries()].map(([key, row]) => [key, { ...row }]),
    ),
    runStarts: source.runStarts.map((row) => ({ ...row })),
  };
}

function copyMutableArrays(target: PoolState, source: PoolState): void {
  target.repos.splice(0, target.repos.length, ...source.repos);
  target.apiTokens.splice(0, target.apiTokens.length, ...source.apiTokens);
  target.sessionTokens.splice(
    0,
    target.sessionTokens.length,
    ...source.sessionTokens,
  );
  target.runStarts.splice(0, target.runStarts.length, ...source.runStarts);
  target.handoffs.clear();

  for (const [key, row] of source.handoffs.entries()) {
    target.handoffs.set(key, row);
  }
}

function executePoolSql(
  state: PoolState,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  if (
    sql.trim() === "SELECT 1" ||
    sql.includes("information_schema.schemata")
  ) {
    return { rows: [{ ok: 1 }] };
  }

  if (sql.includes("FROM information_schema.tables")) {
    return { rows: [{ table_schema: "org_shared" }] };
  }

  if (sql.includes("lore.login_handoffs")) {
    return handleHandoffSql(state.handoffs, sql, params);
  }

  return executeDomainSql(state, sql, params);
}

function executeDomainSql(
  state: PoolState,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  const pipelineRows = executePipelineSql(state, sql, params);

  if (pipelineRows) {
    return pipelineRows;
  }

  return executeLoreSql(state, sql, params);
}

function executePipelineSql(
  state: PoolState,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } | null {
  if (
    sql.includes("pipeline.user_session_tokens") &&
    !sql.trimStart().startsWith("UPDATE pipeline.api_tokens")
  ) {
    return handleSessionTokensSql(state, sql, params);
  }

  if (sql.includes("pipeline.api_tokens")) {
    return handleApiTokensSql(state, sql, params);
  }

  return sql.includes("pipeline.tasks") ? handleTasksSql(sql) : null;
}

function executeLoreSql(
  state: PoolState,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  if (sql.includes("lore.run_starts")) {
    return handleRunStartsSql(state.runStarts, sql, params);
  }

  if (sql.includes("lore.repos")) {
    return handleReposSql(state.repos, sql, params);
  }

  return { rows: [] };
}

function handleRunStartsSql(
  runStarts: Array<Record<string, unknown>>,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  if (!/INSERT\s+INTO\s+lore\.run_starts/i.test(sql)) {
    return { rows: [] };
  }
  const columns = insertColumnsOf(sql, "lore.run_starts");
  const mapped = mapColumns(columns, params);

  runStarts.push({
    runId: mapped.run_id ?? null,
    startKind: mapped.start_kind ?? null,
    actorGithubId:
      mapped.actor_github_id == null ? null : String(mapped.actor_github_id),
    githubRepoId:
      mapped.github_repo_id == null ? null : String(mapped.github_repo_id),
  });

  return { rows: [] };
}

function handleHandoffSql(
  handoffs: Map<string, Record<string, unknown>>,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  if (sql.includes("INSERT INTO lore.login_handoffs")) {
    const columns = insertColumnsOf(sql, "lore.login_handoffs");
    const row = mapColumns(columns, params);

    handoffs.set(String(row.code_hash), row);

    return { rows: [] };
  }

  const row = handoffs.get(String(params[0]));

  if (!row || row.phase !== String(params[1])) {
    return { rows: [] };
  }
  handoffs.delete(String(params[0]));

  return {
    rows: [
      {
        returnUrl: row.return_url,
        grant: JSON.parse(String(row.grant_json)),
        encryptedTokens: row.encrypted_tokens,
        generation: row.generation ?? null,
        accessTokenExpiresAt: row.access_token_expires_at,
        refreshTokenExpiresAt: row.refresh_token_expires_at,
      },
    ],
  };
}

function handleApiTokensSql(
  state: PoolState,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  if (sql.includes("INSERT INTO pipeline.api_tokens")) {
    return insertApiToken(state, sql, params);
  }

  const row = state.apiTokens.find((entry) => entry.token_hash === params[0]);

  return { rows: row ? [projectTokenRow(state, row)] : [] };
}

function insertApiToken(
  state: PoolState,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  const columns = insertColumnsOf(sql, "pipeline.api_tokens");
  const row = mapColumns(columns, params);
  const now = new Date(nowMs);
  const stored: Record<string, unknown> = {
    ...row,
    id: randomUUID(),
    created_at: now,
    repos_refreshed_at: row.repos_refreshed_at ?? now,
    revoked_at: null,
  };

  state.apiTokens.push(stored);

  return {
    rows: [
      {
        id: stored.id,
        name: stored.name,
        scopes: stored.scopes,
        created_at: now.toISOString(),
      },
    ],
  };
}

function projectTokenRow(
  state: PoolState,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const sessionRow = state.sessionTokens.find(
    (entry) => entry.token_id === row.id,
  );
  const refreshedAt = row.repos_refreshed_at ?? row.created_at;
  const encryptedTokens = sessionRow?.encrypted_tokens ?? null;

  return {
    id: row.id,
    scopes: row.scopes,
    kind: row.kind,
    github_id: row.github_id,
    login: row.login,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    repos: row.repos,
    startedAt: row.created_at,
    expiresAt: row.expires_at ?? null,
    revokedAt: row.revoked_at,
    generation: row.generation,
    reposRefreshedAt: refreshedAt,
    repos_refreshed_at: refreshedAt,
    encryptedTokens,
    encrypted_tokens: encryptedTokens,
  };
}

function handleSessionTokensSql(
  state: PoolState,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  if (sql.includes("INSERT INTO pipeline.user_session_tokens")) {
    const columns = insertColumnsOf(sql, "pipeline.user_session_tokens");

    state.sessionTokens.push(mapColumns(columns, params));

    return { rows: [] };
  }

  const row = state.sessionTokens.find((entry) => entry.token_id === params[0]);

  return {
    rows: row
      ? [
          {
            token_id: row.token_id,
            tokenId: row.token_id,
            encrypted_tokens: row.encrypted_tokens,
            encryptedTokens: row.encrypted_tokens,
            accessTokenExpiresAt: row.access_token_expires_at,
          },
        ]
      : [],
  };
}

function handleTasksSql(sql: string): {
  rows: Array<Record<string, unknown>>;
} {
  if (sql.includes("INSERT INTO pipeline.tasks")) {
    return {
      rows: [
        {
          id: "task-1",
          task_type: "onboard",
          status: "pending",
          priority: "normal",
          created_at: new Date(nowMs).toISOString(),
        },
      ],
    };
  }

  if (sql.includes("UPDATE pipeline.tasks")) {
    return { rows: [{ id: "task-1" }] };
  }

  return { rows: [] };
}

function handleReposSql(
  repos: Array<Record<string, unknown>>,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  if (sql.includes("INSERT INTO lore.repos")) {
    return insertRepoRow(repos, sql, params);
  }
  const target = String(params[0] ?? "").toLowerCase();
  const matched = repos.filter(
    (repo) => String(repo.fullName).toLowerCase() === target,
  );

  return {
    rows: matched.map((repo) => ({
      id: repo.id,
      full_name: repo.fullName,
      github_id: repo.github_id,
    })),
  };
}

function insertRepoRow(
  repos: Array<Record<string, unknown>>,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  const columns = insertColumnsOf(sql, "lore.repos");
  const mapped = mapColumns(columns, params);
  const fullName = String(mapped.full_name ?? params[2]);
  const existing = repos.find((repo) => repo.fullName === fullName);

  if (existing) {
    return { rows: [{ id: existing.id }] };
  }
  const added = {
    id: randomUUID(),
    fullName,
    github_id: String(mapped.github_id ?? "2002"),
  };

  repos.push(added);

  return { rows: [{ id: added.id }] };
}

function insertColumnsOf(sql: string, tableName: string): string[] {
  const escaped = tableName.replace(".", "\\.");
  const match = new RegExp(
    `INSERT INTO\\s+${escaped}\\s*\\(([^)]+)\\)`,
    "i",
  ).exec(sql);

  return (match?.[1] ?? "").split(",").map((col) => col.trim().toLowerCase());
}

function mapColumns(
  columns: string[],
  params: unknown[],
): Record<string, unknown> {
  const record: Record<string, unknown> = {};

  columns.forEach((col, index) => {
    record[col] = params[index];
  });

  return record;
}
