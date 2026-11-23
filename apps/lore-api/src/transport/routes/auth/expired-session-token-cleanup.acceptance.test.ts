import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { buildServer } from "../../../app/build-server.js";

const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const UI_URL = "https://lore.example";
const FIXED_NOW_MS = new Date("2026-11-23T12:00:00.000Z").getTime();
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

interface ViewerIdentity {
  id: number;
  login: string;
  name: string;
}

interface CleanupPoolState {
  handoffs: Map<string, Record<string, unknown>>;
  apiTokens: Array<Record<string, unknown>>;
  sessionTokens: Array<Record<string, unknown>>;
  failNextSessionTokenCleanup: boolean;
  txSnapshot: {
    handoffs: Map<string, Record<string, unknown>>;
    apiTokens: Array<Record<string, unknown>>;
    sessionTokens: Array<Record<string, unknown>>;
  } | null;
}

describe("Expired session token cleanup timer (FR-021)", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      now: FIXED_NOW_MS,
      toFake: ["Date", "setInterval", "clearInterval"],
    });
    configureEnv();
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };
  });

  it("deletes stored tokens of every expired session on the 1-minute cleanup timer while keeping live sessions intact and continuing after a failed sweep", async () => {
    const harness = createCleanupHarness();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const outcome = await runCleanupScenario(harness);

      expect(outcome.observed).toEqual(outcome.expected);
    } finally {
      warn.mockRestore();
      await harness.server.stop();
    }
  });
});

async function runCleanupScenario(
  harness: ReturnType<typeof createCleanupHarness>,
) {
  const { adaSessionId, bobSessionId } = await setupTimedSessions(harness);
  const beforeAnyExpiry = await advanceBeforeExpiry(harness);
  const afterAdaExpired = await advancePastAdaExpiry(harness);
  const afterFailedSweep = await triggerFailedSweepAtBobExpiry(harness);

  await vi.advanceTimersByTimeAsync(MINUTE_MS);

  return {
    observed: {
      beforeAnyExpiry,
      afterAdaExpired,
      afterFailedSweep,
      afterRecoverySweep: storedTokenIds(harness.state),
      apiTokensStillPresent: harness.state.apiTokens.length,
    },
    expected: {
      beforeAnyExpiry: [adaSessionId, bobSessionId].sort(),
      afterAdaExpired: {
        remainingTokenIds: [bobSessionId],
        apiTokenCount: 2,
      },
      afterFailedSweep: {
        failArmed: false,
        remainingTokenIds: [bobSessionId],
      },
      afterRecoverySweep: [],
      apiTokensStillPresent: 2,
    },
  };
}

async function setupTimedSessions(
  harness: ReturnType<typeof createCleanupHarness>,
) {
  const adaSessionId = await signInSession(harness, {
    id: 4242,
    login: "ada",
    name: "Ada",
  });

  vi.setSystemTime(FIXED_NOW_MS + 4 * HOUR_MS);
  const bobSessionId = await signInSession(harness, {
    id: 9999,
    login: "bob",
    name: "Bob",
  });

  return { adaSessionId, bobSessionId };
}

async function advanceBeforeExpiry(
  harness: ReturnType<typeof createCleanupHarness>,
) {
  vi.setSystemTime(FIXED_NOW_MS + 7 * HOUR_MS + 58 * MINUTE_MS);
  await vi.advanceTimersByTimeAsync(MINUTE_MS);

  return storedTokenIds(harness.state);
}

async function advancePastAdaExpiry(
  harness: ReturnType<typeof createCleanupHarness>,
) {
  await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);

  return {
    remainingTokenIds: storedTokenIds(harness.state),
    apiTokenCount: harness.state.apiTokens.length,
  };
}

async function triggerFailedSweepAtBobExpiry(
  harness: ReturnType<typeof createCleanupHarness>,
) {
  vi.setSystemTime(FIXED_NOW_MS + 11 * HOUR_MS + 59 * MINUTE_MS);
  harness.state.failNextSessionTokenCleanup = true;
  await vi.advanceTimersByTimeAsync(MINUTE_MS);

  return {
    failArmed: harness.state.failNextSessionTokenCleanup,
    remainingTokenIds: storedTokenIds(harness.state),
  };
}

function configureEnv(): void {
  process.env.GITHUB_APP_CLIENT_ID = "Iv1.app-client-1";
  process.env.GITHUB_APP_CLIENT_SECRET = "app-secret-1";
  process.env.GITHUB_APP_INSTALLATION_ID = "12345";
  process.env.LORE_API_URL = "https://lore-api.example";
  process.env.LORE_UI_URL = UI_URL;
  process.env.GITHUB_ORG = "re-cinq";
  process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
}

function createCleanupHarness() {
  const state: CleanupPoolState = {
    handoffs: new Map(),
    apiTokens: [],
    sessionTokens: [],
    failNextSessionTokenCleanup: false,
    txSnapshot: null,
  };
  let activeViewer: ViewerIdentity = { id: 4242, login: "ada", name: "Ada" };
  const pool = createCleanupPool(state);
  const server = buildServer(() => pool);

  globalThis.fetch = createGithubFetch(() => activeViewer);

  return {
    server,
    state,
    setActiveViewer: (viewer: ViewerIdentity) => {
      activeViewer = viewer;
    },
  };
}

async function signInSession(
  harness: ReturnType<typeof createCleanupHarness>,
  viewer: ViewerIdentity,
): Promise<string> {
  harness.setActiveViewer(viewer);
  const loginRes = await harness.server.inject({
    method: "GET",
    url: `/api/auth/login?return=${encodeURIComponent(`${UI_URL}/auth/callback`)}`,
  });
  const stateCode =
    new URL(String(loginRes.headers.location)).searchParams.get("state") ?? "";
  const callbackRes = await harness.server.inject({
    method: "GET",
    url: `/api/auth/callback?code=gh-code&state=${encodeURIComponent(stateCode)}`,
  });
  const redeemCode =
    new URL(String(callbackRes.headers.location)).searchParams.get("code") ??
    "";

  await harness.server.inject({
    method: "POST",
    url: "/api/auth/redeem",
    payload: { code: redeemCode },
  });

  return String(harness.state.apiTokens.at(-1)?.id ?? "");
}

function createGithubFetch(getViewer: () => ViewerIdentity): typeof fetch {
  return async (input) => routeGithubFetch(String(input), getViewer());
}

function routeGithubFetch(url: string, viewer: ViewerIdentity): Response {
  if (url === "https://github.com/login/oauth/access_token") {
    return jsonResponse({
      access_token: `ghu_access_${viewer.login}`,
      expires_in: 28800,
      refresh_token: `ghr_refresh_${viewer.login}`,
      refresh_token_expires_in: 15897600,
      token_type: "bearer",
    });
  }

  if (url === "https://api.github.com/user") {
    return jsonResponse({
      id: viewer.id,
      login: viewer.login,
      name: viewer.name,
      avatar_url: "https://a/1",
    });
  }

  if (url === "https://api.github.com/user/memberships/orgs/re-cinq") {
    return jsonResponse({ state: "active", role: "member" });
  }

  if (
    url ===
    "https://api.github.com/user/installations/12345/repositories?per_page=100"
  ) {
    return jsonResponse({
      repositories: [
        { full_name: "re-cinq/lore", owner: { login: "re-cinq" } },
      ],
    });
  }

  return jsonResponse({ message: `unexpected URL ${url}` }, 404);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createCleanupPool(state: CleanupPoolState): Pool {
  const query = async (rawSql: string, params: unknown[] = []) =>
    executeCleanupSql(state, String(rawSql).trim(), params);
  const client = { query, release: () => {} };

  return {
    query,
    connect: async () => client,
  } as unknown as Pool;
}

const TX_SQL = new Set(["BEGIN", "COMMIT", "ROLLBACK"]);

function executeCleanupSql(
  state: CleanupPoolState,
  sql: string,
  params: unknown[],
) {
  if (TX_SQL.has(sql)) {
    return handleTxSql(state, sql);
  }

  if (sql.includes("lore.login_handoffs")) {
    return executeHandoffSql(state, sql, params);
  }

  if (sql.includes("pipeline.user_session_tokens")) {
    return executeSessionTokenSql(state, sql, params);
  }

  if (sql.includes("pipeline.api_tokens")) {
    return executeApiTokenSql(state, sql, params);
  }

  return { rows: [] };
}

function handleTxSql(state: CleanupPoolState, sql: string) {
  if (sql === "BEGIN") {
    state.txSnapshot = {
      handoffs: new Map(state.handoffs),
      apiTokens: state.apiTokens.map((row) => ({ ...row })),
      sessionTokens: state.sessionTokens.map((row) => ({ ...row })),
    };

    return { rows: [] };
  }

  if (sql === "ROLLBACK" && state.txSnapshot) {
    state.handoffs = state.txSnapshot.handoffs;
    state.apiTokens = state.txSnapshot.apiTokens;
    state.sessionTokens = state.txSnapshot.sessionTokens;
  }

  state.txSnapshot = null;

  return { rows: [] };
}

function executeHandoffSql(
  state: CleanupPoolState,
  sql: string,
  params: unknown[],
) {
  if (sql.includes("INSERT INTO lore.login_handoffs")) {
    return insertHandoffRow(state.handoffs, sql, params);
  }

  if (
    sql.includes("DELETE FROM lore.login_handoffs") &&
    sql.includes("RETURNING")
  ) {
    return takeHandoffRow(state.handoffs, params);
  }

  if (!sql.includes("DELETE FROM lore.login_handoffs")) {
    return { rows: [] };
  }

  return sweepExpiredHandoffs(state.handoffs);
}

function insertHandoffRow(
  handoffs: Map<string, Record<string, unknown>>,
  sql: string,
  params: unknown[],
) {
  const columns = parseInsertColumns(sql, "lore.login_handoffs");
  const entry = mapColumns(columns, params);

  handoffs.set(String(entry.code_hash), entry);

  return { rows: [] };
}

function takeHandoffRow(
  handoffs: Map<string, Record<string, unknown>>,
  params: unknown[],
) {
  const key = String(params[0]);
  const entry = handoffs.get(key);

  if (!entry || entry.phase !== String(params[1])) {
    return { rows: [] };
  }

  if ((entry.expires_at as Date).getTime() <= Date.now()) {
    return { rows: [] };
  }

  handoffs.delete(key);

  return { rows: [projectHandoffRow(entry)] };
}

function projectHandoffRow(entry: Record<string, unknown>) {
  return {
    returnUrl: entry.return_url,
    grant: JSON.parse(String(entry.grant_json)),
    encryptedTokens: entry.encrypted_tokens ?? null,
    generation: entry.generation ?? null,
    accessTokenExpiresAt: entry.access_token_expires_at ?? null,
    refreshTokenExpiresAt: entry.refresh_token_expires_at ?? null,
  };
}

function sweepExpiredHandoffs(handoffs: Map<string, Record<string, unknown>>) {
  for (const [key, entry] of handoffs.entries()) {
    if ((entry.expires_at as Date).getTime() <= Date.now()) {
      handoffs.delete(key);
    }
  }

  return { rows: [] };
}

function executeSessionTokenSql(
  state: CleanupPoolState,
  sql: string,
  params: unknown[],
) {
  if (sql.includes("INSERT INTO pipeline.user_session_tokens")) {
    const columns = parseInsertColumns(sql, "pipeline.user_session_tokens");

    state.sessionTokens.push(mapColumns(columns, params));

    return { rows: [] };
  }

  if (sql.includes("DELETE FROM pipeline.user_session_tokens")) {
    return sweepExpiredSessionTokens(state, sql, params);
  }

  return { rows: [] };
}

function sweepExpiredSessionTokens(
  state: CleanupPoolState,
  sql: string,
  params: unknown[],
) {
  if (state.failNextSessionTokenCleanup) {
    state.failNextSessionTokenCleanup = false;
    throw new Error("connection reset during session token cleanup");
  }

  if (Array.isArray(params[0])) {
    const doomedIds = new Set(params[0].map((id) => String(id)));

    state.sessionTokens = state.sessionTokens.filter(
      (row) => !doomedIds.has(String(row.token_id)),
    );

    return { rows: [] };
  }

  if (!sql.includes("pipeline.api_tokens") || !sql.includes("expires_at")) {
    return { rows: [] };
  }

  const cutoff = params[0] instanceof Date ? params[0].getTime() : Date.now();
  const expiredIds = new Set(
    state.apiTokens
      .filter((row) => isExpiredAt(row.expires_at, cutoff))
      .map((row) => String(row.id)),
  );

  state.sessionTokens = state.sessionTokens.filter(
    (row) => !expiredIds.has(String(row.token_id)),
  );

  return { rows: [] };
}

function executeApiTokenSql(
  state: CleanupPoolState,
  sql: string,
  params: unknown[],
) {
  if (sql.includes("INSERT INTO pipeline.api_tokens")) {
    return insertApiToken(state.apiTokens, sql, params);
  }

  if (sql.includes("SELECT") && sql.includes("expires_at")) {
    const cutoff = params[0] instanceof Date ? params[0].getTime() : Date.now();

    return {
      rows: state.apiTokens
        .filter((row) => isExpiredAt(row.expires_at, cutoff))
        .map((row) => ({ id: row.id })),
    };
  }

  return { rows: [] };
}

function isExpiredAt(expiresAt: unknown, cutoffMs: number): boolean {
  if (!(expiresAt instanceof Date)) {
    return false;
  }

  return expiresAt.getTime() <= cutoffMs;
}

function insertApiToken(
  apiTokens: Array<Record<string, unknown>>,
  sql: string,
  params: unknown[],
) {
  const columns = parseInsertColumns(sql, "pipeline.api_tokens");
  const entry = mapColumns(columns, params);
  const id = randomUUID();

  entry.id = id;
  apiTokens.push(entry);

  return {
    rows: [
      {
        id,
        name: entry.name,
        scopes: entry.scopes ?? [],
        created_at: new Date(FIXED_NOW_MS),
      },
    ],
  };
}

function storedTokenIds(state: CleanupPoolState): string[] {
  return state.sessionTokens.map((row) => String(row.token_id)).sort();
}

function parseInsertColumns(sql: string, tableName: string): string[] {
  const tableIndex = sql.indexOf(tableName);

  if (tableIndex === -1) {
    return [];
  }
  const openParen = sql.indexOf("(", tableIndex + tableName.length);
  const closeParen = sql.indexOf(")", openParen + 1);

  if (openParen === -1 || closeParen === -1) {
    return [];
  }

  return sql
    .slice(openParen + 1, closeParen)
    .split(",")
    .map((col) => col.trim());
}

function mapColumns(
  columns: string[],
  params: unknown[],
): Record<string, unknown> {
  const entry: Record<string, unknown> = {};

  columns.forEach((col, index) => {
    entry[col] = params[index];
  });

  return entry;
}
