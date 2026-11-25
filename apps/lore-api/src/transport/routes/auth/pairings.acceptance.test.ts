import { randomBytes, randomUUID } from "node:crypto";
import type { Server } from "@hapi/hapi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import {
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";

const API_URL = "https://lore-api.example.com";
const UI_URL = "https://lore-ui.example.com";
const GITHUB_ORG = "acme";
const INSTALLATION_ID = "42";
const APP_TOKEN = "ghs_test_installation";
const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const BASE_NOW_MS = new Date("2026-11-25T10:00:00.000Z").getTime();

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

interface PersonFixture {
  githubId: number;
  login: string;
  name: string;
  avatarUrl: string;
  oauthCode: string;
  accessToken: string;
  refreshToken: string;
}

const ALICE: PersonFixture = {
  githubId: 1001,
  login: "alice",
  name: "Alice",
  avatarUrl: "https://a/alice",
  oauthCode: "code-alice",
  accessToken: "ghu_alice_access",
  refreshToken: "ghr_alice_refresh",
};

const BOB: PersonFixture = {
  githubId: 1002,
  login: "bob",
  name: "Bob",
  avatarUrl: "https://a/bob",
  oauthCode: "code-bob",
  accessToken: "ghu_bob_access",
  refreshToken: "ghr_bob_refresh",
};

const CAROL: PersonFixture = {
  githubId: 1003,
  login: "carol",
  name: "Carol",
  avatarUrl: "https://a/carol",
  oauthCode: "code-carol",
  accessToken: "ghu_carol_access",
  refreshToken: "ghr_carol_refresh",
};

interface AdvisoryLockEvent {
  githubId: number;
  inTx: boolean;
  tokensAtLock: number;
}

interface PoolState {
  pairings: Array<Record<string, unknown>>;
  apiTokens: Array<Record<string, unknown>>;
  sessionTokens: Array<Record<string, unknown>>;
  handoffs: Map<string, Record<string, unknown>>;
  generations: Map<number, number>;
  advisoryLocks: AdvisoryLockEvent[];
}

describe("Device pairing sign-in endpoints (FR-416, FR-426, FR-418 to FR-422, FR-467)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: BASE_NOW_MS, toFake: ["Date"] });
    configureEnv();
  });

  afterEach(() => {
    vi.useRealTimers();
    setPool(null as never);
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };
  });

  it("creates a pairing without credentials storing only a hashed secret, confirms it with a signed-in person session, and claims a single session for that person", async () => {
    const harness = createHarness();
    const aliceToken = await signInUser(harness.server, ALICE);
    const created = await createPairing(harness.server, "mcp");
    const createdBody = created.body;
    const storedPairing = harness.pairings()[0];
    const pendingClaim = await claimPairing(
      harness.server,
      String(createdBody.secret ?? ""),
    );
    const confirmReply = await confirmPairing(
      harness.server,
      aliceToken,
      String(createdBody.code ?? ""),
    );
    const claimReply = await claimPairing(
      harness.server,
      String(createdBody.secret ?? ""),
    );
    const claimedToken = String(claimReply.body.token ?? "");
    const meReply = await readMe(harness.server, claimedToken);

    expect({
      createStatus: created.statusCode,
      shortCode: isShortCode(createdBody.code),
      hasSecret: isOpaqueSecret(createdBody.secret),
      leaksSecret: storedPairing
        ? JSON.stringify(storedPairing).includes(String(createdBody.secret))
        : true,
      pendingClaimRefused: isClientRefusal(pendingClaim.statusCode),
    }).toEqual({
      createStatus: 201,
      shortCode: true,
      hasSecret: true,
      leaksSecret: false,
      pendingClaimRefused: true,
    });
    expect({
      confirmStatus: confirmReply.statusCode,
      claimStatus: claimReply.statusCode,
      tokenFormat: /^lore_[0-9a-f]{64}$/.test(claimedToken),
      claimedUser: claimReply.body.user,
      meStatus: meReply.statusCode,
      meLogin: meReply.body.login,
      sessionTokenRows: harness.sessionTokens().length,
    }).toEqual({
      confirmStatus: 200,
      claimStatus: 200,
      tokenFormat: true,
      claimedUser: {
        login: ALICE.login,
        name: ALICE.name,
        avatar_url: ALICE.avatarUrl,
      },
      meStatus: 200,
      meLogin: ALICE.login,
      sessionTokenRows: 1,
    });
  });

  it("accepts confirmation only from an active org member session passing the FR-236 membership check", async () => {
    const harness = createHarness();
    const aliceToken = await signInUser(harness.server, ALICE);
    const pairing = await createPairing(harness.server, "vscode");

    vi.setSystemTime(new Date(BASE_NOW_MS + 5 * 60_000 + 1_000));
    harness.removeMember(ALICE.login);
    const removedConfirm = await confirmPairing(
      harness.server,
      aliceToken,
      pairing.code,
    );
    const afterRemovedClaim = await claimPairing(
      harness.server,
      pairing.secret,
    );
    const anonymousConfirm = await confirmPairing(
      harness.server,
      null,
      pairing.code,
    );
    const serviceConfirm = await confirmPairing(
      harness.server,
      LEGACY_TOKEN,
      pairing.code,
    );

    expect({
      anonymousStatus: anonymousConfirm.statusCode,
      serviceStatus: serviceConfirm.statusCode,
      removedStatus: removedConfirm.statusCode,
      claimAfterRemovedRefused: isClientRefusal(afterRemovedClaim.statusCode),
    }).toEqual({
      anonymousStatus: 401,
      serviceStatus: 403,
      removedStatus: 401,
      claimAfterRemovedRefused: true,
    });

    const bobToken = await signInUser(harness.server, BOB);
    const bobConfirm = await confirmPairing(
      harness.server,
      bobToken,
      pairing.code,
    );
    const bobClaim = await claimPairing(harness.server, pairing.secret);

    expect({
      bobConfirmStatus: bobConfirm.statusCode,
      bobClaimStatus: bobClaim.statusCode,
      bobClaimLogin: (bobClaim.body.user as Record<string, unknown> | undefined)
        ?.login,
    }).toEqual({
      bobConfirmStatus: 200,
      bobClaimStatus: 200,
      bobClaimLogin: BOB.login,
    });
  });

  it("creates the pairing session under the person advisory lock and refuses claim when the person generation moved ahead of the confirming session", async () => {
    const harness = createHarness();
    const aliceToken = await signInUser(harness.server, ALICE);
    const pairingA = await createPairing(harness.server, "mcp");

    await confirmPairing(harness.server, aliceToken, pairingA.code);
    const locksBefore = harness.advisoryLocks().length;
    const tokensBefore = harness.apiTokens().length;
    const claimA = await claimPairing(harness.server, pairingA.secret);

    expect({
      claimAStatus: claimA.statusCode,
      aliceLockBeforeInsert: hasLockBeforeInsert(
        harness.advisoryLocks().slice(locksBefore),
        ALICE.githubId,
        tokensBefore,
      ),
      aliceClaimedGeneration: latestTokenGeneration(
        harness.apiTokens().slice(tokensBefore),
        ALICE.githubId,
      ),
    }).toEqual({
      claimAStatus: 200,
      aliceLockBeforeInsert: true,
      aliceClaimedGeneration: 0,
    });

    const bobToken = await signInUser(harness.server, BOB);
    const pairingB = await createPairing(harness.server, "mcp");

    await confirmPairing(harness.server, bobToken, pairingB.code);
    harness.bumpGeneration(BOB.githubId);
    const tokensBeforeStaleClaim = harness.apiTokens().length;
    const staleClaim = await claimPairing(harness.server, pairingB.secret);

    expect({
      staleClaimStatus: staleClaim.statusCode,
      staleCreatedRows: harness.apiTokens().length - tokensBeforeStaleClaim,
    }).toEqual({
      staleClaimStatus: 401,
      staleCreatedRows: 0,
    });

    harness.bumpGeneration(CAROL.githubId);
    const carolToken = await signInUser(harness.server, CAROL);
    const pairingC = await createPairing(harness.server, "vscode");

    await confirmPairing(harness.server, carolToken, pairingC.code);
    const tokensBeforeCarolClaim = harness.apiTokens().length;
    const claimC = await claimPairing(harness.server, pairingC.secret);

    expect({
      claimCStatus: claimC.statusCode,
      carolClaimedGeneration: latestTokenGeneration(
        harness.apiTokens().slice(tokensBeforeCarolClaim),
        CAROL.githubId,
      ),
    }).toEqual({
      claimCStatus: 200,
      carolClaimedGeneration: 1,
    });
  });

  it("refuses a pairing not confirmed within ten minutes at both confirm and claim, and refuses a second claim for the same pairing", async () => {
    const harness = createHarness();
    const aliceToken = await signInUser(harness.server, ALICE);
    const expiredPairing = await createPairing(harness.server, "mcp");

    vi.setSystemTime(new Date(BASE_NOW_MS + 10 * 60_000 + 1_000));
    const expiredConfirm = await confirmPairing(
      harness.server,
      aliceToken,
      expiredPairing.code,
    );
    const expiredClaim = await claimPairing(
      harness.server,
      expiredPairing.secret,
    );

    expect({
      expiredConfirmRefused: isClientRefusal(expiredConfirm.statusCode),
      expiredClaimRefused: isClientRefusal(expiredClaim.statusCode),
    }).toEqual({
      expiredConfirmRefused: true,
      expiredClaimRefused: true,
    });

    const freshPairing = await createPairing(harness.server, "mcp");

    await confirmPairing(harness.server, aliceToken, freshPairing.code);
    const tokensBeforeFirstClaim = harness.apiTokens().length;
    const firstClaim = await claimPairing(harness.server, freshPairing.secret);
    const secondClaim = await claimPairing(harness.server, freshPairing.secret);

    expect({
      firstClaimStatus: firstClaim.statusCode,
      secondClaimRefused: isClientRefusal(secondClaim.statusCode),
      createdSessions: harness.apiTokens().length - tokensBeforeFirstClaim,
    }).toEqual({
      firstClaimStatus: 200,
      secondClaimRefused: true,
      createdSessions: 1,
    });
  });
});

function isShortCode(candidate: unknown): boolean {
  return (
    typeof candidate === "string" &&
    candidate.length > 0 &&
    candidate.length <= 16
  );
}

function isOpaqueSecret(candidate: unknown): boolean {
  return typeof candidate === "string" && candidate.length >= 32;
}

function isClientRefusal(statusCode: number): boolean {
  return statusCode >= 400 && statusCode < 500;
}

function hasLockBeforeInsert(
  locks: AdvisoryLockEvent[],
  githubId: number,
  tokensBefore: number,
): boolean {
  return locks.some(
    (entry) =>
      entry.githubId === githubId &&
      entry.inTx &&
      entry.tokensAtLock === tokensBefore,
  );
}

function latestTokenGeneration(
  tokens: Array<Record<string, unknown>>,
  githubId: number,
): unknown {
  const matches = tokens.filter((row) => Number(row.github_id) === githubId);

  return matches.at(-1)?.generation ?? null;
}

async function createPairing(server: Server, clientKind: string) {
  const res = await server.inject({
    method: "POST",
    url: "/api/auth/pairings",
    payload: { client_kind: clientKind },
  });
  const body = parseJsonBody(res.payload);

  return {
    statusCode: res.statusCode,
    body,
    code: String(body.code ?? ""),
    secret: String(body.secret ?? ""),
  };
}

async function confirmPairing(
  server: Server,
  token: string | null,
  code: string,
) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  const res = await server.inject({
    method: "POST",
    url: "/api/auth/pairings/confirm",
    headers,
    payload: { code },
  });

  return { statusCode: res.statusCode, body: parseJsonBody(res.payload) };
}

async function claimPairing(server: Server, secret: string) {
  const res = await server.inject({
    method: "POST",
    url: "/api/auth/pairings/claim",
    payload: { secret },
  });

  return { statusCode: res.statusCode, body: parseJsonBody(res.payload) };
}

async function readMe(server: Server, token: string) {
  const res = await server.inject({
    method: "GET",
    url: "/api/auth/me",
    headers: { authorization: `Bearer ${token}` },
  });

  return { statusCode: res.statusCode, body: parseJsonBody(res.payload) };
}

function parseJsonBody(payload: string): Record<string, unknown> {
  if (!payload) {
    return {};
  }

  return JSON.parse(payload) as Record<string, unknown>;
}

async function signInUser(
  server: Server,
  person: PersonFixture,
): Promise<string> {
  const loginRes = await server.inject({
    method: "GET",
    url: `/api/auth/login?return=${encodeURIComponent(`${UI_URL}/inbox`)}`,
  });
  const state =
    new URL(String(loginRes.headers.location)).searchParams.get("state") ?? "";
  const callbackRes = await server.inject({
    method: "GET",
    url: `/api/auth/callback?code=${encodeURIComponent(person.oauthCode)}&state=${encodeURIComponent(state)}`,
  });
  const code =
    new URL(String(callbackRes.headers.location)).searchParams.get("code") ??
    "";
  const redeemRes = await server.inject({
    method: "POST",
    url: "/api/auth/redeem",
    payload: { code },
  });

  return String(parseJsonBody(redeemRes.payload).token ?? "");
}

function configureEnv(): void {
  process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  process.env.LORE_INGEST_URL = API_URL;
  process.env.LORE_API_URL = API_URL;
  process.env.LORE_UI_URL = UI_URL;
  process.env.GITHUB_APP_CLIENT_ID = "Iv1.testclient";
  process.env.GITHUB_APP_CLIENT_SECRET = "app-client-secret";
  process.env.GITHUB_APP_INSTALLATION_ID = INSTALLATION_ID;
  process.env.GITHUB_ORG = GITHUB_ORG;
  process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  process.env.GITHUB_TOKEN = APP_TOKEN;
}

function createHarness() {
  const state = emptyPoolState();
  const removedMembers = new Set<string>();
  const pool = createFakePool(state);

  setPool(pool as never);
  globalThis.fetch = createGithubFetch(removedMembers);
  const server = buildServer(() => pool as never);

  return {
    server,
    pairings: () => state.pairings,
    apiTokens: () => state.apiTokens,
    sessionTokens: () => state.sessionTokens,
    advisoryLocks: () => state.advisoryLocks,
    removeMember: (login: string) => removedMembers.add(login),
    bumpGeneration: (githubId: number) => incrementGeneration(state, githubId),
  };
}

function emptyPoolState(): PoolState {
  return {
    pairings: [],
    apiTokens: [],
    sessionTokens: [],
    handoffs: new Map(),
    generations: new Map(),
    advisoryLocks: [],
  };
}

function incrementGeneration(state: PoolState, githubId: number): void {
  state.generations.set(githubId, (state.generations.get(githubId) ?? 0) + 1);
}

function createGithubFetch(removedMembers: Set<string>): typeof fetch {
  return async (input, init) => routeGithubFetch(input, init, removedMembers);
}

function routeGithubFetch(
  input: string | URL | Request,
  init: RequestInit | undefined,
  removedMembers: Set<string>,
): Response {
  const url = requestUrl(input);

  if (
    url.hostname === "github.com" &&
    url.pathname === "/login/oauth/access_token"
  ) {
    return oauthTokenReply(init?.body);
  }

  if (url.hostname === "api.github.com") {
    return githubApiReply(
      url,
      headerValue(init?.headers, "authorization"),
      removedMembers,
    );
  }

  return new Response("not found", { status: 404 });
}

function requestUrl(input: string | URL | Request): URL {
  return new URL(input instanceof Request ? input.url : input.toString());
}

function oauthTokenReply(rawBody: BodyInit | null | undefined): Response {
  const body = String(rawBody ?? "");
  const person = peopleList().find((p) => body.includes(p.oauthCode)) ?? ALICE;

  return jsonResponse({
    access_token: person.accessToken,
    token_type: "bearer",
    expires_in: 28_800,
    refresh_token: person.refreshToken,
    refresh_token_expires_in: 15_811_200,
  });
}

function githubApiReply(
  url: URL,
  authorization: string,
  removedMembers: Set<string>,
): Response {
  if (url.pathname === "/user") {
    const person = personByAccessToken(authorization);

    return jsonResponse({
      id: person.githubId,
      login: person.login,
      name: person.name,
      avatar_url: person.avatarUrl,
    });
  }

  return githubOrgOrInstallReply(url, removedMembers);
}

function githubOrgOrInstallReply(
  url: URL,
  removedMembers: Set<string>,
): Response {
  if (url.pathname === `/user/memberships/orgs/${GITHUB_ORG}`) {
    return jsonResponse({ state: "active", role: "member" });
  }

  const orgMatch = new RegExp(`^/orgs/${GITHUB_ORG}/memberships/([^/]+)$`).exec(
    url.pathname,
  );

  if (orgMatch) {
    return removedMembers.has(orgMatch[1])
      ? jsonResponse({ message: "Not Found" }, 404)
      : jsonResponse({ state: "active", role: "member" });
  }

  if (url.pathname === `/user/installations/${INSTALLATION_ID}/repositories`) {
    return jsonResponse({
      total_count: 1,
      repositories: [
        { id: 101, full_name: "acme/app", owner: { login: "acme" } },
      ],
    });
  }

  return jsonResponse({ message: "Not Found" }, 404);
}

function personByAccessToken(authorization: string): PersonFixture {
  return (
    peopleList().find((p) => authorization.includes(p.accessToken)) ?? ALICE
  );
}

function peopleList(): PersonFixture[] {
  return [ALICE, BOB, CAROL];
}

function headerValue(headers: HeadersInit | undefined, name: string): string {
  if (!headers) {
    return "";
  }

  if (headers instanceof Headers) {
    return headers.get(name) ?? "";
  }

  return headerEntryValue(
    Array.isArray(headers) ? headers : Object.entries(headers),
    name,
  );
}

function headerEntryValue(
  entries: Array<[string, string]>,
  name: string,
): string {
  const found = entries.find(([key]) => key.toLowerCase() === name);

  return found?.[1] ?? "";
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
    query: async (rawSql: string, params: unknown[] = []) =>
      runTxQuery(tx, state, String(rawSql), params),
    release: vi.fn(),
  }));

  pool.query.mockImplementation(
    async (rawSql: string, params: unknown[] = []) =>
      executeSql(state, "pool", String(rawSql), params),
  );

  return pool;
}

function runTxQuery(
  tx: { active: boolean; staged: PoolState },
  committed: PoolState,
  rawSql: string,
  params: unknown[],
) {
  const trimmed = rawSql.trim();

  if (trimmed === "BEGIN") {
    tx.active = true;
    tx.staged = clonePoolState(committed);

    return { rows: [] };
  }

  if (trimmed === "COMMIT") {
    tx.active = false;
    applyCommitted(committed, tx.staged);

    return { rows: [] };
  }

  if (trimmed === "ROLLBACK") {
    tx.active = false;

    return { rows: [] };
  }

  return executeSql(
    tx.active ? tx.staged : committed,
    tx.active ? "tx" : "pool",
    rawSql,
    params,
  );
}

function clonePoolState(source: PoolState): PoolState {
  return {
    pairings: source.pairings.map((row) => ({ ...row })),
    apiTokens: source.apiTokens.map((row) => ({ ...row })),
    sessionTokens: source.sessionTokens.map((row) => ({ ...row })),
    handoffs: new Map(
      [...source.handoffs.entries()].map(([k, v]) => [k, { ...v }]),
    ),
    generations: new Map(source.generations),
    advisoryLocks: [...source.advisoryLocks],
  };
}

function applyCommitted(target: PoolState, source: PoolState): void {
  target.pairings.splice(0, target.pairings.length, ...source.pairings);
  target.apiTokens.splice(0, target.apiTokens.length, ...source.apiTokens);
  target.sessionTokens.splice(
    0,
    target.sessionTokens.length,
    ...source.sessionTokens,
  );
  replaceMap(target.handoffs, source.handoffs);
  replaceMap(target.generations, source.generations);
  target.advisoryLocks.splice(
    0,
    target.advisoryLocks.length,
    ...source.advisoryLocks,
  );
}

function replaceMap<K, V>(target: Map<K, V>, source: Map<K, V>): void {
  target.clear();

  for (const [key, value] of source) {
    target.set(key, value);
  }
}

function executeSql(
  state: PoolState,
  scope: "tx" | "pool",
  rawSql: string,
  params: unknown[],
) {
  const sql = rawSql.replace(/\s+/g, " ").trim();

  if (sql.includes("pg_advisory_xact_lock")) {
    state.advisoryLocks.push({
      githubId: Number(params[0]),
      inTx: scope === "tx",
      tokensAtLock: state.apiTokens.length,
    });

    return { rows: [] };
  }

  if (sql.includes("lore.pairings")) {
    return executePairingsSql(state.pairings, sql, params);
  }

  if (sql.includes("lore.login_handoffs")) {
    return executeHandoffSql(state.handoffs, sql, params);
  }

  return executeAuthTablesSql(state, sql, params);
}

function executeAuthTablesSql(
  state: PoolState,
  sql: string,
  params: unknown[],
) {
  if (sql.includes("pipeline.person_generations")) {
    return executeGenerationSql(state.generations, sql, params);
  }

  if (isSessionTokensPrimarySql(sql)) {
    return executeSessionTokensSql(state.sessionTokens, sql, params);
  }

  if (sql.includes("pipeline.api_tokens")) {
    return executeApiTokensSql(state, sql, params);
  }

  return { rows: [] };
}

function isSessionTokensPrimarySql(sql: string): boolean {
  if (/^SELECT\b/i.test(sql)) {
    return sql.includes("FROM pipeline.user_session_tokens");
  }

  return (
    /^INSERT INTO pipeline\.user_session_tokens\b/i.test(sql) ||
    /^UPDATE pipeline\.user_session_tokens\b/i.test(sql) ||
    /^DELETE FROM pipeline\.user_session_tokens\b/i.test(sql)
  );
}

function executeGenerationSql(
  generations: Map<number, number>,
  sql: string,
  params: unknown[],
) {
  const githubId = Number(params[0]);

  if (/^SELECT/i.test(sql)) {
    const gen = generations.get(githubId);

    return { rows: gen === undefined ? [] : [{ generation: gen }] };
  }

  generations.set(githubId, (generations.get(githubId) ?? 0) + 1);

  return { rows: [] };
}

function executeHandoffSql(
  handoffs: Map<string, Record<string, unknown>>,
  sql: string,
  params: unknown[],
) {
  if (/^INSERT/i.test(sql)) {
    return insertHandoffRow(handoffs, sql, params);
  }

  if (
    /DELETE FROM lore\.login_handoffs/i.test(sql) &&
    sql.includes("RETURNING")
  ) {
    return takeHandoffRow(handoffs, String(params[0]));
  }

  return { rows: [] };
}

function insertHandoffRow(
  handoffs: Map<string, Record<string, unknown>>,
  sql: string,
  params: unknown[],
) {
  const cols = insertColumns(sql, "lore.login_handoffs");
  const row = mapColumns(cols, params);

  handoffs.set(String(row.code_hash), row);

  return { rows: [] };
}

function takeHandoffRow(
  handoffs: Map<string, Record<string, unknown>>,
  hash: string,
) {
  const row = handoffs.get(hash);

  handoffs.delete(hash);

  return { rows: row ? [projectHandoffRow(row)] : [] };
}

function projectHandoffRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  return {
    returnUrl: row.return_url,
    grant: parseHandoffGrant(row.grant_json),
    encryptedTokens: row.encrypted_tokens ?? null,
    generation: row.generation ?? null,
    accessTokenExpiresAt: row.access_token_expires_at ?? null,
    refreshTokenExpiresAt: row.refresh_token_expires_at ?? null,
  };
}

function parseHandoffGrant(rawGrant: unknown): unknown {
  if (typeof rawGrant === "string") {
    return JSON.parse(rawGrant);
  }

  return rawGrant ?? null;
}

function executeSessionTokensSql(
  sessionTokens: Array<Record<string, unknown>>,
  sql: string,
  params: unknown[],
) {
  if (/^INSERT/i.test(sql)) {
    const cols = insertColumns(sql, "pipeline.user_session_tokens");

    sessionTokens.push(mapColumns(cols, params));

    return { rows: [] };
  }

  if (/^DELETE/i.test(sql)) {
    return { rows: [] };
  }

  const found = sessionTokens.find((row) => row.token_id === params[0]);

  return { rows: found ? [projectSessionTokenRow(found)] : [] };
}

function projectSessionTokenRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...row,
    encryptedTokens: row.encrypted_tokens,
    accessTokenExpiresAt: row.access_token_expires_at ?? null,
    refreshTokenExpiresAt: row.refresh_token_expires_at ?? null,
    refreshingUntil: row.refreshing_until ?? null,
  };
}

function executeApiTokensSql(state: PoolState, sql: string, params: unknown[]) {
  if (/^INSERT/i.test(sql)) {
    return insertApiTokenRow(state.apiTokens, sql, params);
  }

  if (/^UPDATE/i.test(sql)) {
    return updateApiTokenRows(state, sql, params);
  }

  if (/^SELECT/i.test(sql)) {
    return selectApiTokenRows(state, sql, params);
  }

  return { rows: [] };
}

function insertApiTokenRow(
  apiTokens: Array<Record<string, unknown>>,
  sql: string,
  params: unknown[],
) {
  const cols = insertColumns(sql, "pipeline.api_tokens");
  const mapped = mapColumns(cols, params);
  const now = new Date(Date.now());
  const row: Record<string, unknown> = {
    id: randomUUID(),
    revoked_at: null,
    created_at: now,
    membership_checked_at: now,
    repos_refreshed_at: now,
    generation: null,
    ...mapped,
  };

  apiTokens.push(row);

  return {
    rows: [
      {
        id: row.id,
        name: row.name,
        scopes: row.scopes,
        created_at: now.toISOString(),
      },
    ],
  };
}

function updateApiTokenRows(state: PoolState, sql: string, params: unknown[]) {
  const now = new Date(Date.now());

  if (sql.includes("WHERE github_id = $1")) {
    return updateApiTokensByGithubId(state.apiTokens, sql, params[0], now);
  }

  if (sql.includes("WHERE id = $1")) {
    return updateApiTokenById(state.apiTokens, sql, params, now);
  }

  const row = state.apiTokens.find(
    (entry) => entry.token_hash === params[0] && entry.revoked_at === null,
  );

  if (!row) {
    return { rows: [] };
  }

  if (sql.includes("last_used = now()")) {
    row.last_used = now;
  }

  return {
    rows: sql.includes("RETURNING") ? [projectApiTokenRow(state, row)] : [],
  };
}

function updateApiTokenById(
  apiTokens: Array<Record<string, unknown>>,
  sql: string,
  params: unknown[],
  now: Date,
) {
  const row = apiTokens.find((entry) => entry.id === params[0]);

  if (row && sql.includes("repos_refreshed_at = now()")) {
    row.repos = params[1];
    row.github_repo_ids = params[2];
    row.repos_refreshed_at = now;
  }

  return { rows: [] };
}

function updateApiTokensByGithubId(
  apiTokens: Array<Record<string, unknown>>,
  sql: string,
  githubId: unknown,
  now: Date,
) {
  const revoked: Array<{ id: unknown }> = [];

  for (const row of apiTokens) {
    if (
      String(row.github_id) === String(githubId) &&
      applyGithubIdTokenUpdate(row, sql, now)
    ) {
      revoked.push({ id: row.id });
    }
  }

  return { rows: sql.includes("RETURNING") ? revoked : [] };
}

function applyGithubIdTokenUpdate(
  row: Record<string, unknown>,
  sql: string,
  now: Date,
): boolean {
  if (sql.includes("membership_checked_at = now()")) {
    row.membership_checked_at = now;
  }

  if (sql.includes("revoked_at = now()") && row.revoked_at === null) {
    row.revoked_at = now;

    return true;
  }

  return false;
}

function selectApiTokenRows(state: PoolState, sql: string, params: unknown[]) {
  const key = params[0];
  const row = state.apiTokens.find(
    (entry) => entry.token_hash === key || entry.id === key,
  );

  return { rows: row ? [projectApiTokenRow(state, row)] : [] };
}

function projectApiTokenRow(
  state: PoolState,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const sessionToken = state.sessionTokens.find(
    (entry) => entry.token_id === row.id,
  );

  return {
    ...row,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    startedAt: row.created_at,
    expiresAt: row.expires_at ?? null,
    revokedAt: row.revoked_at ?? null,
    reposRefreshedAt: row.repos_refreshed_at ?? row.created_at,
    encryptedTokens: sessionToken?.encrypted_tokens ?? null,
  };
}

function executePairingsSql(
  pairings: Array<Record<string, unknown>>,
  sql: string,
  params: unknown[],
) {
  if (/^INSERT/i.test(sql)) {
    return insertPairingRow(pairings, sql, params);
  }

  if (/^SELECT/i.test(sql)) {
    return selectPairingRows(pairings, sql, params);
  }

  if (/^UPDATE/i.test(sql)) {
    return updatePairingRows(pairings, sql, params);
  }

  if (/^DELETE/i.test(sql)) {
    return deletePairingRows(pairings, sql, params);
  }

  return { rows: [] };
}

function insertPairingRow(
  pairings: Array<Record<string, unknown>>,
  sql: string,
  params: unknown[],
) {
  const cols = insertColumns(sql, "lore.pairings");
  const valuesMatch = /VALUES\s*\(([^;]+?)\)(?:\s+RETURNING|\s*$)/i.exec(sql);
  const rawExprs = splitTopLevelCommas(valuesMatch?.[1] ?? "");
  const now = new Date(Date.now());
  const row: Record<string, unknown> = { id: randomUUID(), created_at: now };

  cols.forEach((col, index) => {
    row[col] = evalSqlExpr(rawExprs[index] ?? "", params, now);
  });
  pairings.push(row);

  return { rows: projectReturning(sql, [row]) };
}

function selectPairingRows(
  pairings: Array<Record<string, unknown>>,
  sql: string,
  params: unknown[],
) {
  const cleanSql = sql.replace(/\s+FOR\s+(?:UPDATE|SHARE)\b.*$/i, "");
  const whereMatch = /\bWHERE\s+(.+)$/i.exec(cleanSql);
  const selectMatch = /^SELECT\s+(.+?)\s+FROM\s+lore\.pairings/i.exec(cleanSql);
  const now = new Date(Date.now());
  const matched = pairings.filter((row) =>
    matchesWhereClause(row, whereMatch?.[1] ?? "", params, now),
  );

  return { rows: projectColumns(selectMatch?.[1] ?? "*", matched) };
}

function updatePairingRows(
  pairings: Array<Record<string, unknown>>,
  sql: string,
  params: unknown[],
) {
  const returningIdx = sql.search(/\bRETURNING\b/i);
  const bodySql = returningIdx >= 0 ? sql.slice(0, returningIdx) : sql;
  const setMatch = /\bSET\s+(.+?)(?:\s+WHERE\s+(.+))?$/i.exec(bodySql);
  const now = new Date(Date.now());
  const matched = pairings.filter((row) =>
    matchesWhereClause(row, setMatch?.[2] ?? "", params, now),
  );

  for (const row of matched) {
    applySetClause(row, setMatch?.[1] ?? "", params, now);
  }

  return { rows: projectReturning(sql, matched) };
}

function deletePairingRows(
  pairings: Array<Record<string, unknown>>,
  sql: string,
  params: unknown[],
) {
  const whereMatch = /\bWHERE\s+(.+?)(?:\s+RETURNING\b|$)/i.exec(sql);
  const now = new Date(Date.now());
  const removed = pairings.filter((row) =>
    matchesWhereClause(row, whereMatch?.[1] ?? "", params, now),
  );
  const kept = pairings.filter((row) => !removed.includes(row));

  pairings.splice(0, pairings.length, ...kept);

  return { rows: projectReturning(sql, removed) };
}

function applySetClause(
  row: Record<string, unknown>,
  setClause: string,
  params: unknown[],
  now: Date,
): void {
  for (const part of splitTopLevelCommas(setClause)) {
    const eqIndex = part.indexOf("=");

    if (eqIndex < 0) {
      continue;
    }

    const col = stripQualifier(part.slice(0, eqIndex).trim());
    const expr = part.slice(eqIndex + 1).trim();

    row[col] = evalSqlExpr(expr, params, now);
  }
}

function matchesWhereClause(
  row: Record<string, unknown>,
  whereClause: string,
  params: unknown[],
  now: Date,
): boolean {
  const trimmed = whereClause.trim();

  if (!trimmed) {
    return true;
  }

  return trimmed
    .split(/\s+AND\s+/i)
    .every((part) => matchesPredicate(row, part.trim(), params, now));
}

function matchesPredicate(
  row: Record<string, unknown>,
  rawClause: string,
  params: unknown[],
  now: Date,
): boolean {
  const clause = stripOuterParens(rawClause);

  if (/\s+OR\s+/i.test(clause)) {
    return clause
      .split(/\s+OR\s+/i)
      .some((branch) => matchesPredicate(row, branch, params, now));
  }

  const nullMatch = /^([a-zA-Z0-9_.]+)\s+IS\s+(NOT\s+)?NULL$/i.exec(clause);

  if (nullMatch) {
    const cell = row[stripQualifier(nullMatch[1])];
    const isNull = cell === null || cell === undefined;

    return nullMatch[2] ? !isNull : isNull;
  }

  return matchesComparison(row, clause, params, now);
}

function matchesComparison(
  row: Record<string, unknown>,
  clause: string,
  params: unknown[],
  now: Date,
): boolean {
  const match = /^([a-zA-Z0-9_.]+)\s*(=|!=|<>|>=|<=|>|<)\s*(.+)$/.exec(clause);

  if (!match) {
    return true;
  }

  const left = row[stripQualifier(match[1])];
  const right = evalSqlExpr(match[3], params, now);

  return compareValues(left, match[2], right);
}

function compareValues(left: unknown, op: string, right: unknown): boolean {
  if (op === "=") {
    return sqlValuesEqual(left, right);
  }

  if (op === "!=" || op === "<>") {
    return !sqlValuesEqual(left, right);
  }

  return compareOrdered(asTimestamp(left), op, asTimestamp(right));
}

function compareOrdered(left: number, op: string, right: number): boolean {
  if (op === ">") {
    return left > right;
  }

  if (op === ">=") {
    return left >= right;
  }

  return op === "<" ? left < right : left <= right;
}

function sqlValuesEqual(left: unknown, right: unknown): boolean {
  if (left instanceof Date || right instanceof Date) {
    return asTimestamp(left) === asTimestamp(right);
  }

  return String(left) === String(right);
}

function asTimestamp(value: unknown): number {
  if (value instanceof Date) {
    return value.getTime();
  }

  if (typeof value === "number") {
    return value;
  }

  return new Date(String(value)).getTime();
}

function evalSqlExpr(expr: string, params: unknown[], now: Date): unknown {
  const trimmed = expr.trim();
  const paramMatch = /^\$(\d+)(?:::[\w\s]+)?$/.exec(trimmed);

  if (paramMatch) {
    return params[Number(paramMatch[1]) - 1];
  }

  if (/^now\(\)$/i.test(trimmed)) {
    return now;
  }

  const intervalMatch = /^now\(\)\s*\+\s*interval\s+'(\d+)\s+minutes?'$/i.exec(
    trimmed,
  );

  if (intervalMatch) {
    return new Date(now.getTime() + Number(intervalMatch[1]) * 60_000);
  }

  return evalSqlLiteral(trimmed, now);
}

function evalSqlLiteral(trimmed: string, now: Date): unknown {
  if (/^true$/i.test(trimmed)) {
    return true;
  }

  if (/^false$/i.test(trimmed)) {
    return false;
  }

  if (/^null$/i.test(trimmed)) {
    return null;
  }

  if (/^gen_random_uuid\(\)$/i.test(trimmed)) {
    return randomUUID();
  }

  const strMatch = /^'([^']*)'$/.exec(trimmed);

  return strMatch ? strMatch[1] : now;
}

function projectReturning(
  sql: string,
  rows: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const match = /\bRETURNING\s+(.+)$/i.exec(sql);

  return match ? projectColumns(match[1], rows) : [];
}

function projectColumns(
  selectList: string,
  rows: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  if (selectList.trim() === "*") {
    return rows.map((row) => ({ ...row }));
  }

  const specs = splitTopLevelCommas(selectList).map(parseColumnAlias);

  return rows.map((row) => {
    const projected: Record<string, unknown> = { ...row };

    for (const spec of specs) {
      if (spec) {
        projected[spec.alias] = row[spec.column];
      }
    }

    return projected;
  });
}

function parseColumnAlias(
  rawPart: string,
): { column: string; alias: string } | null {
  const part = rawPart.trim();
  const aliased = /^([a-zA-Z0-9_.]+)\s+AS\s+"?(\w+)"?$/i.exec(part);

  if (aliased) {
    return { column: stripQualifier(aliased[1]), alias: aliased[2] };
  }

  const plain = /^([a-zA-Z0-9_.]+)$/.exec(part);

  return plain
    ? { column: stripQualifier(plain[1]), alias: stripQualifier(plain[1]) }
    : null;
}

function stripOuterParens(text: string): string {
  const trimmed = text.trim();

  if (trimmed.startsWith("(") && trimmed.endsWith(")")) {
    return trimmed.slice(1, -1).trim();
  }

  return trimmed;
}

function stripQualifier(name: string): string {
  const parts = name.trim().split(".");

  return parts[parts.length - 1] ?? name.trim();
}

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    depth += parenDelta(ch);

    if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }

  parts.push(text.slice(start).trim());

  return parts.filter(Boolean);
}

function parenDelta(ch: string): number {
  if (ch === "(") {
    return 1;
  }

  return ch === ")" ? -1 : 0;
}

function insertColumns(sql: string, tableName: string): string[] {
  const escaped = tableName.replace(".", "\\.");
  const match = new RegExp(
    `INSERT INTO\\s+${escaped}\\s*\\(([^)]+)\\)`,
    "i",
  ).exec(sql);

  return (match?.[1] ?? "").split(",").map((col) => col.trim());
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

describe("Device pairing refusals (FR-416, FR-419, FR-421, FR-422)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: BASE_NOW_MS, toFake: ["Date"] });
    configureEnv();
  });

  afterEach(() => {
    vi.useRealTimers();
    setPool(null as never);
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };
  });

  it("refuses a confirmation carrying a made-up bearer token and leaves the pairing unconfirmed", async () => {
    const harness = createHarness();
    const pairing = await createPairing(harness.server, "mcp");
    const forged = await confirmPairing(
      harness.server,
      `lore_${"0".repeat(64)}`,
      String(pairing.body.code ?? ""),
    );
    const claim = await claimPairing(
      harness.server,
      String(pairing.body.secret ?? ""),
    );

    expect({
      forgedStatus: forged.statusCode,
      confirmed: harness.pairings()[0]?.confirmed_at ?? null,
      claimRefused: isClientRefusal(claim.statusCode),
      tokensMinted: harness.apiTokens().length,
    }).toEqual({
      forgedStatus: 401,
      confirmed: null,
      claimRefused: true,
      tokensMinted: 0,
    });
  });

  it("refuses a second person confirming a pairing another person already confirmed, so the claim yields the first person's session", async () => {
    const harness = createHarness();
    const aliceToken = await signInUser(harness.server, ALICE);
    const bobToken = await signInUser(harness.server, BOB);
    const pairing = await createPairing(harness.server, "mcp");
    const code = String(pairing.body.code ?? "");
    const aliceConfirm = await confirmPairing(harness.server, aliceToken, code);
    const bobConfirm = await confirmPairing(harness.server, bobToken, code);
    const claim = await claimPairing(
      harness.server,
      String(pairing.body.secret ?? ""),
    );

    expect({
      aliceConfirmStatus: aliceConfirm.statusCode,
      bobConfirmRefused: isClientRefusal(bobConfirm.statusCode),
      confirmedBy: Number(harness.pairings()[0]?.confirmed_github_id),
      claimLogin: (claim.body.user as Record<string, unknown> | undefined)
        ?.login,
    }).toEqual({
      aliceConfirmStatus: 200,
      bobConfirmRefused: true,
      confirmedBy: ALICE.githubId,
      claimLogin: ALICE.login,
    });
  });

  it("refuses a claim with a made-up, missing or oversized secret and mints no session", async () => {
    const harness = createHarness();
    const aliceToken = await signInUser(harness.server, ALICE);
    const pairing = await createPairing(harness.server, "mcp");

    await confirmPairing(
      harness.server,
      aliceToken,
      String(pairing.body.code ?? ""),
    );
    const tokensBefore = harness.apiTokens().length;
    const madeUp = await claimPairing(
      harness.server,
      randomBytes(32).toString("base64url"),
    );
    const missing = await harness.server.inject({
      method: "POST",
      url: "/api/auth/pairings/claim",
      payload: {},
    });
    const oversized = await claimPairing(harness.server, "a".repeat(129));
    const wrongType = await harness.server.inject({
      method: "POST",
      url: "/api/auth/pairings/claim",
      payload: { secret: 42 },
    });

    expect({
      madeUpStatus: madeUp.statusCode,
      missingStatus: missing.statusCode,
      oversizedStatus: oversized.statusCode,
      wrongTypeStatus: wrongType.statusCode,
      minted: harness.apiTokens().length - tokensBefore,
      claimedAt: harness.pairings()[0]?.claimed_at ?? null,
    }).toEqual({
      madeUpStatus: 404,
      missingStatus: 400,
      oversizedStatus: 400,
      wrongTypeStatus: 400,
      minted: 0,
      claimedAt: null,
    });
  });

  it("refuses a confirmation when GitHub refuses to answer the org membership re-check (403), and leaves the pairing unconfirmed", async () => {
    const startMs = BASE_NOW_MS + 60 * 60_000;

    vi.setSystemTime(new Date(startMs));
    const harness = createHarness();
    const carolToken = await signInUser(harness.server, CAROL);
    const pairing = await createPairing(harness.server, "mcp");
    const answering = globalThis.fetch;

    globalThis.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();

      return url.includes(`/orgs/${GITHUB_ORG}/memberships/`)
        ? jsonResponse(
            { message: "Resource not accessible by integration" },
            403,
          )
        : answering(input, init);
    };
    vi.setSystemTime(new Date(startMs + 5 * 60_000 + 1_000));
    const confirm = await confirmPairing(
      harness.server,
      carolToken,
      pairing.code,
    );

    expect({
      confirmStatus: confirm.statusCode,
      confirmed: harness.pairings()[0]?.confirmed_at ?? null,
    }).toEqual({ confirmStatus: 502, confirmed: null });
  });

  it("refuses missing, malformed and oversized pairing and confirmation bodies without storing or confirming anything", async () => {
    const harness = createHarness();
    const noKind = await harness.server.inject({
      method: "POST",
      url: "/api/auth/pairings",
      payload: {},
    });
    const longKind = await createPairing(harness.server, "k".repeat(65));

    expect({
      noKind: noKind.statusCode,
      longKind: longKind.statusCode,
      pairingsAfterBadCreates: harness.pairings().length,
    }).toEqual({
      noKind: 400,
      longKind: 400,
      pairingsAfterBadCreates: 0,
    });

    const aliceToken = await signInUser(harness.server, ALICE);
    const pairing = await createPairing(harness.server, "mcp");
    const confirmWith = (payload: unknown) =>
      harness.server.inject({
        method: "POST",
        url: "/api/auth/pairings/confirm",
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: payload as object,
      });
    const noCode = await confirmWith({});
    const numericCode = await confirmWith({ code: 12345678 });
    const longCode = await confirmWith({ code: "A".repeat(33) });
    const unknownCode = await confirmWith({ code: "ZZZZZZZZ" });

    expect({
      createStatus: pairing.statusCode,
      noCode: noCode.statusCode,
      numericCode: numericCode.statusCode,
      longCode: longCode.statusCode,
      unknownCode: unknownCode.statusCode,
      confirmed: harness.pairings()[0]?.confirmed_at ?? null,
    }).toEqual({
      createStatus: 201,
      noCode: 400,
      numericCode: 400,
      longCode: 400,
      unknownCode: 404,
      confirmed: null,
    });
  });
});
