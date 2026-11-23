import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { buildServer } from "../../../app/build-server.js";
import { generationOf } from "../../../work/auth/person-access.js";
import { onSessionEnded } from "../../../work/auth/session-ended.js";

const API_URL = "https://lore-api.example.com";
const UI_URL = "https://lore-ui.example.com";
const GITHUB_ORG = "acme";
const INSTALLATION_ID = "42";
const REPO_WEBHOOK_SECRET = "repo-webhook-secret-only";
const APP_WEBHOOK_SECRET_PRIMARY = "app-webhook-secret-primary";
const APP_WEBHOOK_SECRET_PREVIOUS = "app-webhook-secret-previous";
const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const FIXED_NOW_MS = new Date("2026-11-23T12:00:00.000Z").getTime();

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

interface ViewerIdentity {
  id: number;
  login: string;
  name: string;
}

interface WebhookPoolState {
  apiTokens: Array<Record<string, unknown>>;
  sessionTokens: Array<Record<string, unknown>>;
  handoffs: Map<string, Record<string, unknown>>;
  generations: Map<number, number>;
  events: Array<{ sql: string; params: unknown[] }>;
  txSnapshot: {
    apiTokens: Array<Record<string, unknown>>;
    sessionTokens: Array<Record<string, unknown>>;
    handoffs: Map<string, Record<string, unknown>>;
    generations: Map<number, number>;
  } | null;
}

describe("GitHub App webhook signature verification and revocation (FR-019, FR-024, FR-020, FR-018, FR-027)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: FIXED_NOW_MS, toFake: ["Date"] });
    configureEnv();
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };
  });

  it("verifies App webhook deliveries before reading the body using the App webhook secret rather than LORE_WEBHOOK_SECRET, and changes nothing on a bad or missing signature", async () => {
    const harness = createWebhookHarness();
    const endedAnnouncements: string[] = [];
    const unsubscribe = onSessionEnded((id) => {
      endedAnnouncements.push(id);
    });

    try {
      const outcome = await runInvalidDeliveryScenario(
        harness,
        endedAnnouncements,
      );

      expect(outcome.statuses).toEqual({
        missingSignatureStatus: 401,
        wrongSignatureStatus: 401,
        repoSecretSignatureStatus: 401,
        unconfiguredRefused: true,
      });
      expect(outcome.unchangedState).toEqual({
        adaMeStatus: 200,
        adaStoredTokens: 1,
        adaRevokedSessions: 0,
        adaGeneration: 0,
        eventsWritten: 0,
        endedAnnouncements: [],
      });
    } finally {
      unsubscribe();
      await harness.server.stop();
    }
  });

  it("accepts both current and previous App webhook secrets during rotation, deleting all stored tokens and ending every session of the revoked person while leaving others intact", async () => {
    const harness = createWebhookHarness();
    const endedAnnouncements: string[] = [];
    const unsubscribe = onSessionEnded((id) => {
      endedAnnouncements.push(id);
    });

    process.env.GITHUB_APP_WEBHOOK_SECRET = APP_WEBHOOK_SECRET_PRIMARY;
    process.env.GITHUB_APP_WEBHOOK_SECRET_PREVIOUS =
      APP_WEBHOOK_SECRET_PREVIOUS;

    try {
      const outcome = await runRotationRevocationScenario(
        harness,
        endedAnnouncements,
      );

      expect(outcome.http).toEqual({
        adaStatus: 202,
        bobStatus: 202,
        adaMeStatuses: [401, 401],
        bobMeStatus: 401,
        caraMeStatus: 200,
      });
      expect(outcome.storage).toEqual(outcome.expectedStorage);
    } finally {
      unsubscribe();
      await harness.server.stop();
    }
  });
});

async function runInvalidDeliveryScenario(
  harness: ReturnType<typeof createWebhookHarness>,
  endedAnnouncements: string[],
) {
  const ada = await signInPerson(harness, {
    id: 4242,
    login: "ada",
    name: "Ada",
  });
  const statuses = await sendInvalidWebhookProbes(harness.server);
  const meAfter = await fetchMe(harness.server, ada.sessionToken);

  return {
    statuses,
    unchangedState: {
      adaMeStatus: meAfter.statusCode,
      adaStoredTokens: countStoredTokensForPerson(harness.state, 4242),
      adaRevokedSessions: countRevokedSessionsForPerson(harness.state, 4242),
      adaGeneration: await generationOf(harness.pool, 4242),
      eventsWritten: harness.state.events.length,
      endedAnnouncements,
    },
  };
}

async function sendInvalidWebhookProbes(
  server: ReturnType<typeof buildServer>,
) {
  const revocationPayload = revocationBodyFor(4242, "ada");
  const missingSignature = await postAppWebhook(server, "{not-json", {
    "x-github-event": "github_app_authorization",
    "x-github-delivery": "app-missing-sig",
  });
  const wrongSignature = await postAppWebhook(server, "{not-json", {
    "x-github-event": "github_app_authorization",
    "x-github-delivery": "app-wrong-sig",
    "x-hub-signature-256": signed(revocationPayload, "wrong-secret"),
  });
  const repoSecretSignature = await postAppWebhook(server, revocationPayload, {
    "x-github-event": "github_app_authorization",
    "x-github-delivery": "app-repo-secret-sig",
    "x-hub-signature-256": signed(revocationPayload, REPO_WEBHOOK_SECRET),
  });

  delete process.env.GITHUB_APP_WEBHOOK_SECRET;
  delete process.env.GITHUB_APP_WEBHOOK_SECRET_PREVIOUS;

  const unconfigured = await postAppWebhook(server, "{not-json", {
    "x-github-event": "github_app_authorization",
    "x-github-delivery": "app-unconfigured",
    "x-hub-signature-256": signed("{not-json", APP_WEBHOOK_SECRET_PRIMARY),
  });

  return {
    missingSignatureStatus: missingSignature.statusCode,
    wrongSignatureStatus: wrongSignature.statusCode,
    repoSecretSignatureStatus: repoSecretSignature.statusCode,
    unconfiguredRefused:
      unconfigured.statusCode === 500 || unconfigured.statusCode === 503,
  };
}

async function runRotationRevocationScenario(
  harness: ReturnType<typeof createWebhookHarness>,
  endedAnnouncements: string[],
) {
  const sessions = await signInFourSessions(harness);
  const deliveries = await deliverRotatedRevocations(harness.server);
  const meResponses = await checkAllSessions(harness.server, sessions);
  const expectedEnded = [
    sessions.adaFirst.sessionId,
    sessions.adaSecond.sessionId,
    sessions.bob.sessionId,
  ].sort();

  return {
    http: { ...deliveries, ...meResponses },
    storage: {
      adaStoredTokens: countStoredTokensForPerson(harness.state, 4242),
      bobStoredTokens: countStoredTokensForPerson(harness.state, 9999),
      caraStoredTokens: countStoredTokensForPerson(harness.state, 7777),
      adaRevokedSessions: countRevokedSessionsForPerson(harness.state, 4242),
      bobRevokedSessions: countRevokedSessionsForPerson(harness.state, 9999),
      caraRevokedSessions: countRevokedSessionsForPerson(harness.state, 7777),
      adaGeneration: await generationOf(harness.pool, 4242),
      bobGeneration: await generationOf(harness.pool, 9999),
      endedAnnouncements: [...endedAnnouncements].sort(),
    },
    expectedStorage: {
      adaStoredTokens: 0,
      bobStoredTokens: 0,
      caraStoredTokens: 1,
      adaRevokedSessions: 2,
      bobRevokedSessions: 1,
      caraRevokedSessions: 0,
      adaGeneration: 1,
      bobGeneration: 1,
      endedAnnouncements: expectedEnded,
    },
  };
}

async function signInFourSessions(
  harness: ReturnType<typeof createWebhookHarness>,
) {
  const adaFirst = await signInPerson(harness, {
    id: 4242,
    login: "ada",
    name: "Ada",
  });
  const adaSecond = await signInPerson(harness, {
    id: 4242,
    login: "ada",
    name: "Ada",
  });
  const bob = await signInPerson(harness, {
    id: 9999,
    login: "bob",
    name: "Bob",
  });
  const cara = await signInPerson(harness, {
    id: 7777,
    login: "cara",
    name: "Cara",
  });

  return { adaFirst, adaSecond, bob, cara };
}

async function deliverRotatedRevocations(
  server: ReturnType<typeof buildServer>,
) {
  const adaPayload = revocationBodyFor(4242, "ada");
  const adaDelivery = await postAppWebhook(server, adaPayload, {
    "x-github-event": "github_app_authorization",
    "x-github-delivery": "app-rotate-prev",
    "x-hub-signature-256": signed(adaPayload, APP_WEBHOOK_SECRET_PREVIOUS),
  });
  const bobPayload = revocationBodyFor(9999, "bob");
  const bobDelivery = await postAppWebhook(server, bobPayload, {
    "x-github-event": "github_app_authorization",
    "x-github-delivery": "app-rotate-curr",
    "x-hub-signature-256": signed(bobPayload, APP_WEBHOOK_SECRET_PRIMARY),
  });

  return {
    adaStatus: adaDelivery.statusCode,
    bobStatus: bobDelivery.statusCode,
  };
}

async function checkAllSessions(
  server: ReturnType<typeof buildServer>,
  sessions: Awaited<ReturnType<typeof signInFourSessions>>,
) {
  const [adaMe1, adaMe2, bobMe, caraMe] = await Promise.all([
    fetchMe(server, sessions.adaFirst.sessionToken),
    fetchMe(server, sessions.adaSecond.sessionToken),
    fetchMe(server, sessions.bob.sessionToken),
    fetchMe(server, sessions.cara.sessionToken),
  ]);

  return {
    adaMeStatuses: [adaMe1.statusCode, adaMe2.statusCode],
    bobMeStatus: bobMe.statusCode,
    caraMeStatus: caraMe.statusCode,
  };
}

function fetchMe(server: ReturnType<typeof buildServer>, token: string) {
  return server.inject({
    method: "GET",
    url: "/api/auth/me",
    headers: { authorization: `Bearer ${token}` },
  });
}

function configureEnv(): void {
  process.env.LORE_API_URL = API_URL;
  process.env.LORE_UI_URL = UI_URL;
  process.env.GITHUB_APP_CLIENT_ID = "Iv1.testclient";
  process.env.GITHUB_APP_CLIENT_SECRET = "app-client-secret";
  process.env.GITHUB_APP_INSTALLATION_ID = INSTALLATION_ID;
  process.env.GITHUB_ORG = GITHUB_ORG;
  process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  process.env.LORE_WEBHOOK_SECRET = REPO_WEBHOOK_SECRET;
  process.env.GITHUB_APP_WEBHOOK_SECRET = APP_WEBHOOK_SECRET_PRIMARY;
  delete process.env.GITHUB_APP_WEBHOOK_SECRET_PREVIOUS;
}

function signed(body: string, secret: string): string {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

function revocationBodyFor(githubId: number, login: string): string {
  return JSON.stringify({
    action: "revoked",
    sender: { id: githubId, login },
  });
}

function postAppWebhook(
  server: ReturnType<typeof buildServer>,
  payload: string,
  headers: Record<string, string>,
) {
  return server.inject({
    method: "POST",
    url: "/api/webhook/github-app",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    payload,
  });
}

function createWebhookHarness() {
  const state: WebhookPoolState = {
    apiTokens: [],
    sessionTokens: [],
    handoffs: new Map(),
    generations: new Map(),
    events: [],
    txSnapshot: null,
  };
  let activeViewer: ViewerIdentity = { id: 4242, login: "ada", name: "Ada" };
  const pool = createWebhookPool(state);
  const server = buildServer(() => pool);

  globalThis.fetch = createGithubFetch(() => activeViewer);

  return {
    server,
    pool,
    state,
    setActiveViewer: (viewer: ViewerIdentity) => {
      activeViewer = viewer;
    },
  };
}

async function signInPerson(
  harness: ReturnType<typeof createWebhookHarness>,
  viewer: ViewerIdentity,
) {
  harness.setActiveViewer(viewer);
  const loginRes = await harness.server.inject({
    method: "GET",
    url: `/api/auth/login?return=${encodeURIComponent(`${UI_URL}/inbox`)}`,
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
  const redeemRes = await harness.server.inject({
    method: "POST",
    url: "/api/auth/redeem",
    payload: { code: redeemCode },
  });
  const payload = redeemRes.result as { token: string };
  const sessionId = String(harness.state.apiTokens.at(-1)?.id ?? "");

  return { sessionId, sessionToken: payload.token };
}

function createGithubFetch(getViewer: () => ViewerIdentity): typeof fetch {
  return async (input) => routeGithubFetch(String(input), getViewer());
}

function routeGithubFetch(url: string, viewer: ViewerIdentity): Response {
  if (url === "https://github.com/login/oauth/access_token") {
    return jsonResponse({
      access_token: `ghu_access_${viewer.login}`,
      token_type: "bearer",
      expires_in: 28800,
      refresh_token: `ghr_refresh_${viewer.login}`,
      refresh_token_expires_in: 15897600,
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

  if (
    url === `https://api.github.com/user/memberships/orgs/${GITHUB_ORG}` ||
    url ===
      `https://api.github.com/orgs/${GITHUB_ORG}/memberships/${viewer.login}`
  ) {
    return jsonResponse({ state: "active", role: "member" });
  }

  if (
    url ===
    `https://api.github.com/user/installations/${INSTALLATION_ID}/repositories?per_page=100`
  ) {
    return jsonResponse({
      repositories: [{ full_name: "acme/app", owner: { login: "acme" } }],
    });
  }

  return jsonResponse({ message: `unexpected ${url}` }, 404);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createWebhookPool(state: WebhookPoolState): Pool {
  const query = async (rawSql: string, params: unknown[] = []) =>
    executeWebhookSql(state, String(rawSql).trim(), params);
  const client = { query, release: () => {} };

  return {
    query,
    connect: async () => client,
  } as unknown as Pool;
}

const TX_STATEMENTS = new Set(["BEGIN", "COMMIT", "ROLLBACK"]);

function executeWebhookSql(
  state: WebhookPoolState,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  if (TX_STATEMENTS.has(sql)) {
    return applyTransactionControl(state, sql);
  }

  if (sql.includes("SET last_used = now()")) {
    return executeApiTokenQuery(state, sql, params);
  }

  return dispatchTableSql(state, sql, params);
}

function dispatchTableSql(
  state: WebhookPoolState,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  if (sql.includes("lore.login_handoffs")) {
    return executeHandoffQuery(state, sql, params);
  }

  if (sql.includes("pipeline.person_generations")) {
    return executeGenerationQuery(state, sql, params);
  }

  if (sql.includes("pipeline.user_session_tokens")) {
    return executeSessionTokenQuery(state, sql, params);
  }

  if (sql.includes("pipeline.api_tokens")) {
    return executeApiTokenQuery(state, sql, params);
  }

  if (sql.includes("pipeline.events")) {
    state.events.push({ sql, params });
  }

  return { rows: [] };
}

function applyTransactionControl(state: WebhookPoolState, sql: string) {
  if (sql === "BEGIN") {
    state.txSnapshot = {
      apiTokens: state.apiTokens.map((row) => ({ ...row })),
      sessionTokens: state.sessionTokens.map((row) => ({ ...row })),
      handoffs: new Map(state.handoffs),
      generations: new Map(state.generations),
    };

    return { rows: [] };
  }

  if (sql === "ROLLBACK" && state.txSnapshot) {
    state.apiTokens = state.txSnapshot.apiTokens;
    state.sessionTokens = state.txSnapshot.sessionTokens;
    state.handoffs = state.txSnapshot.handoffs;
    state.generations = state.txSnapshot.generations;
  }

  state.txSnapshot = null;

  return { rows: [] };
}

function executeHandoffQuery(
  state: WebhookPoolState,
  sql: string,
  params: unknown[],
) {
  if (sql.includes("INSERT INTO lore.login_handoffs")) {
    return insertHandoffRow(state.handoffs, sql, params);
  }

  if (
    !sql.includes("DELETE FROM lore.login_handoffs") ||
    !sql.includes("RETURNING")
  ) {
    return { rows: [] };
  }

  return takeHandoffRow(state.handoffs, params);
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

function executeGenerationQuery(
  state: WebhookPoolState,
  sql: string,
  params: unknown[],
) {
  const githubId = Number(params[0]);

  if (!sql.includes("INSERT INTO pipeline.person_generations")) {
    const generation = state.generations.get(githubId);

    return {
      rows: generation === undefined ? [] : [{ generation }],
    };
  }

  const current = state.generations.get(githubId) ?? 0;

  state.generations.set(githubId, current + 1);

  return { rows: [] };
}

function executeSessionTokenQuery(
  state: WebhookPoolState,
  sql: string,
  params: unknown[],
) {
  if (sql.includes("INSERT INTO pipeline.user_session_tokens")) {
    const columns = parseInsertColumns(sql, "pipeline.user_session_tokens");
    const row = mapColumns(columns, params);

    state.sessionTokens.push(row);

    return { rows: [] };
  }

  if (!sql.includes("DELETE FROM pipeline.user_session_tokens")) {
    return { rows: [] };
  }

  const githubId = Number(params[0]);
  const personSessionIds = new Set(
    state.apiTokens
      .filter((row) => Number(row.github_id) === githubId)
      .map((row) => String(row.id)),
  );

  state.sessionTokens = state.sessionTokens.filter(
    (row) => !personSessionIds.has(String(row.token_id)),
  );

  return { rows: [] };
}

function executeApiTokenQuery(
  state: WebhookPoolState,
  sql: string,
  params: unknown[],
) {
  if (sql.includes("INSERT INTO pipeline.api_tokens")) {
    return insertApiTokenRow(state.apiTokens, sql, params);
  }

  if (sql.includes("SET last_used = now()")) {
    return lookupApiTokenRow(state, String(params[0]));
  }

  if (sql.includes("SET revoked_at = now()")) {
    return revokePersonApiTokenRows(state.apiTokens, Number(params[0]));
  }

  return { rows: [] };
}

function insertApiTokenRow(
  apiTokens: Array<Record<string, unknown>>,
  sql: string,
  params: unknown[],
) {
  const columns = parseInsertColumns(sql, "pipeline.api_tokens");
  const entry = mapColumns(columns, params);
  const id = randomUUID();
  const now = new Date(Date.now());

  entry.id = id;
  entry.revoked_at = null;
  entry.created_at = now;
  entry.repos_refreshed_at = now;
  apiTokens.push(entry);

  return {
    rows: [
      {
        id,
        name: entry.name,
        scopes: entry.scopes ?? [],
        created_at: now.toISOString(),
      },
    ],
  };
}

function lookupApiTokenRow(state: WebhookPoolState, tokenHash: string) {
  const row = state.apiTokens.find(
    (entry) => entry.token_hash === tokenHash && entry.revoked_at === null,
  );

  if (!row || isExpired(row.expires_at)) {
    return { rows: [] };
  }
  const tokenPair = state.sessionTokens.find(
    (entry) => entry.token_id === row.id,
  );

  return { rows: [projectApiTokenRow(row, tokenPair)] };
}

function projectApiTokenRow(
  row: Record<string, unknown>,
  tokenPair: Record<string, unknown> | undefined,
) {
  return {
    id: row.id,
    scopes: row.scopes,
    kind: row.kind,
    login: row.login,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    repos: row.repos,
    github_id: row.github_id,
    githubRepoId: row.github_repo_id,
    membership_checked_at: row.membership_checked_at ?? null,
    reposRefreshedAt: row.repos_refreshed_at ?? null,
    encryptedTokens: tokenPair?.encrypted_tokens ?? null,
    startedAt: row.created_at,
    expiresAt: row.expires_at ?? null,
  };
}

function isExpired(expiresAt: unknown): boolean {
  if (!(expiresAt instanceof Date)) {
    return false;
  }

  return expiresAt.getTime() <= Date.now();
}

function revokePersonApiTokenRows(
  apiTokens: Array<Record<string, unknown>>,
  githubId: number,
) {
  const revoked: Array<{ id: string }> = [];

  for (const row of apiTokens) {
    if (Number(row.github_id) === githubId && row.revoked_at === null) {
      row.revoked_at = new Date(Date.now());
      revoked.push({ id: String(row.id) });
    }
  }

  return { rows: revoked };
}

function countStoredTokensForPerson(
  state: WebhookPoolState,
  githubId: number,
): number {
  const ids = new Set(
    state.apiTokens
      .filter((row) => Number(row.github_id) === githubId)
      .map((row) => String(row.id)),
  );

  return state.sessionTokens.filter((row) => ids.has(String(row.token_id)))
    .length;
}

function countRevokedSessionsForPerson(
  state: WebhookPoolState,
  githubId: number,
): number {
  return state.apiTokens.filter(
    (row) => Number(row.github_id) === githubId && row.revoked_at !== null,
  ).length;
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
