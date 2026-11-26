import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Server } from "@hapi/hapi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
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

interface PoolState {
  pairings: Array<Record<string, unknown>>;
  apiTokens: Array<Record<string, unknown>>;
  sessionTokens: Array<Record<string, unknown>>;
  handoffs: Map<string, Record<string, unknown>>;
  generations: Map<number, number>;
  repos: Array<Record<string, unknown>>;
}

interface GithubStubControls {
  removedMembers: Set<string>;
  installationRepos: Array<{ id: number; full_name: string }>;
  repoPermissions: Map<string, string>;
  installRepoRequests: string[];
  repoDetailsAuthHeaders: string[];
}

describe("Pairing availability, web page metadata, and session lifecycle (FR-352, FR-423, FR-424, FR-425)", () => {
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

  it("answers 200 with available true anonymously when web pairing sign-in is configured and false when OAuth sign-in is unconfigured", async () => {
    const harness = createHarness();
    const availableRes = await harness.server.inject({
      method: "GET",
      url: "/api/auth/pairings/available",
    });

    delete process.env.GITHUB_APP_CLIENT_ID;
    delete process.env.GITHUB_APP_CLIENT_SECRET;

    const unavailableRes = await harness.server.inject({
      method: "GET",
      url: "/api/auth/pairings/available",
    });

    expect({
      availableStatus: availableRes.statusCode,
      availableBody: parseJson(availableRes.payload),
      unavailableStatus: unavailableRes.statusCode,
      unavailableBody: parseJson(unavailableRes.payload),
    }).toEqual({
      availableStatus: 200,
      availableBody: { available: true },
      unavailableStatus: 200,
      unavailableBody: { available: false },
    });
  });

  it("enforces repo levels, five-minute repository and membership checks, and ending every session on removal for a pairing session", async () => {
    const harness = createHarness();
    const { token: webToken } = await signInOnWeb(harness.server, ALICE);
    const { token: pairToken } = await pairClient(harness.server, webToken);
    const initialLevels = await exerciseInitialRepoLevels(harness, pairToken);
    const repoRefresh = await exerciseFiveMinuteRepoRefresh(harness, pairToken);
    const afterRemoval = await exerciseMemberRemoval(
      harness,
      webToken,
      pairToken,
    );

    expect({ ...initialLevels, ...repoRefresh, ...afterRemoval }).toEqual({
      readable: { status: 200, allowed: true },
      unlisted: { status: 200, allowed: false },
      unlistedDetailsStatus: 403,
      insufficientOnboardStatus: 403,
      staleRepoAfterRefresh: { status: 200, allowed: false },
      addedRepoAfterRefresh: { status: 200, allowed: true },
      refreshedViaPersonToken: true,
      pairAfterRemovalStatus: 401,
      webAfterRemovalStatus: 401,
    });
  });

  it("stores no GitHub token row for the pairing session and uses the same person's stored GitHub token found by numeric user id", async () => {
    const harness = createHarness();
    const { token: webToken } = await signInOnWeb(harness.server, ALICE);
    const webSessionRow = findTokenRow(harness.state.apiTokens, webToken);
    const { token: pairToken } = await pairClient(harness.server, webToken);

    const detailsRes = await harness.server.inject({
      method: "GET",
      url: "/api/repos/acme/app/github/details",
      headers: { authorization: `Bearer ${pairToken}` },
    });
    const pairSessionRow = findTokenRow(harness.state.apiTokens, pairToken);

    expect({
      sessionTokenOwnerIds: harness.state.sessionTokens.map(
        (row) => row.token_id,
      ),
      pairHasOwnToken: harness.state.sessionTokens.some(
        (row) => row.token_id === pairSessionRow?.id,
      ),
      detailsStatus: detailsRes.statusCode,
      detailsBody: parseJson(detailsRes.payload),
      repoDetailsAuthHeaders: harness.github.repoDetailsAuthHeaders,
    }).toEqual({
      sessionTokenOwnerIds: [webSessionRow?.id],
      pairHasOwnToken: false,
      detailsStatus: 200,
      detailsBody: {
        description: "Acme app repo",
        default_branch: "main",
        html_url: "https://github.com/acme/app",
      },
      repoDetailsAuthHeaders: [`Bearer ${ALICE.accessToken}`],
    });
  });

  it("refuses a pairing session request that needs GitHub with a sign-in-on-the-web answer when no stored token exists and keeps the pairing session", async () => {
    const harness = createHarness();
    const { token: webToken } = await signInOnWeb(harness.server, ALICE);
    const { token: pairToken } = await pairClient(harness.server, webToken);

    const logoutRes = await harness.server.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { authorization: `Bearer ${webToken}` },
    });
    const whileSignedOut = await exerciseSignedOutGithubRefusal(
      harness,
      pairToken,
    );

    await signInOnWeb(harness.server, ALICE);
    const restoredDetails = await harness.server.inject({
      method: "GET",
      url: "/api/repos/acme/app/github/details",
      headers: { authorization: `Bearer ${pairToken}` },
    });

    expect({
      logoutStatus: logoutRes.statusCode,
      ...whileSignedOut,
      restoredStatus: restoredDetails.statusCode,
    }).toEqual({
      logoutStatus: 200,
      isClientRefusal: true,
      tellsToSignInOnWeb: true,
      githubCallsWhileSignedOut: 0,
      meAfterRefusalStatus: 200,
      restoredStatus: 200,
    });
  });

  it("refuses the pairing lookup to a caller with no credential and to one with a made-up bearer token, telling neither what asked", async () => {
    const harness = createHarness();
    const created = await harness.server.inject({
      method: "POST",
      url: "/api/auth/pairings",
      payload: { client_kind: "vscode-extension" },
    });
    const { code } = parseJson(created.payload) as { code: string };
    const anonymous = await harness.server.inject({
      method: "GET",
      url: `/api/auth/pairings/${code}`,
    });
    const madeUp = await harness.server.inject({
      method: "GET",
      url: `/api/auth/pairings/${code}`,
      headers: { authorization: `Bearer lore_made_up_${randomUUID()}` },
    });

    expect({
      anonymousStatus: anonymous.statusCode,
      anonymousLeaksKind: anonymous.payload.includes("vscode-extension"),
      madeUpStatus: madeUp.statusCode,
      madeUpLeaksKind: madeUp.payload.includes("vscode-extension"),
    }).toEqual({
      anonymousStatus: 401,
      anonymousLeaksKind: false,
      madeUpStatus: 401,
      madeUpLeaksKind: false,
    });
  });

  it("refuses a pairing lookup whose code is oversized with a 400, before reading any pairing", async () => {
    const harness = createHarness();
    const { token: webToken } = await signInOnWeb(harness.server, ALICE);
    const pairingReads: string[] = [];
    const query = harness.pool.query.getMockImplementation();

    harness.pool.query.mockImplementation(
      async (rawSql: string, params: unknown[] = []) => {
        if (String(rawSql).includes("lore.pairings")) {
          pairingReads.push(String(rawSql));
        }

        return query?.(rawSql, params);
      },
    );
    const oversized = await harness.server.inject({
      method: "GET",
      url: `/api/auth/pairings/${"A".repeat(33)}`,
      headers: { authorization: `Bearer ${webToken}` },
    });

    expect({
      status: oversized.statusCode,
      pairingReads,
    }).toEqual({ status: 400, pairingReads: [] });
  });
});

function configureEnv(): void {
  process.env.LORE_INGEST_TOKEN = "legacy-ingest-token";
  process.env.LORE_API_URL = API_URL;
  process.env.LORE_UI_URL = UI_URL;
  process.env.GITHUB_APP_CLIENT_ID = "Iv1.app-client-1";
  process.env.GITHUB_APP_CLIENT_SECRET = "app-client-secret";
  process.env.GITHUB_APP_INSTALLATION_ID = INSTALLATION_ID;
  process.env.GITHUB_ORG = GITHUB_ORG;
  process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  process.env.GITHUB_TOKEN = APP_TOKEN;
}

function createHarness() {
  const state: PoolState = {
    pairings: [],
    apiTokens: [],
    sessionTokens: [],
    handoffs: new Map(),
    generations: new Map(),
    repos: [{ id: "repo-1", full_name: "acme/app", github_id: "101" }],
  };
  const github: GithubStubControls = {
    removedMembers: new Set(),
    installationRepos: [{ id: 101, full_name: "acme/app" }],
    repoPermissions: new Map([["acme/app", "admin"]]),
    installRepoRequests: [],
    repoDetailsAuthHeaders: [],
  };

  installGithubFetch(github);
  const pool = createFakePool(state);

  setPool(pool as never);
  const server = buildServer(() => pool as never);

  return { server, state, github, pool };
}

async function signInOnWeb(server: Server, person: PersonFixture) {
  const loginRes = await server.inject(
    `/api/auth/login?return=${encodeURIComponent(`${UI_URL}/auth/callback`)}`,
  );
  const state =
    new URL(String(loginRes.headers.location ?? "")).searchParams.get(
      "state",
    ) ?? "";
  const callbackRes = await server.inject(
    `/api/auth/callback?code=${person.oauthCode}&state=${state}`,
  );
  const redeemCode =
    new URL(String(callbackRes.headers.location ?? "")).searchParams.get(
      "code",
    ) ?? "";
  const redeemRes = await server.inject({
    method: "POST",
    url: "/api/auth/redeem",
    payload: { code: redeemCode },
  });
  const body = parseJson(redeemRes.payload) as { token: string };
  const meRes = await server.inject({
    method: "GET",
    url: "/api/auth/me",
    headers: { authorization: `Bearer ${body.token}` },
  });
  const me = parseJson(meRes.payload) as { session_id?: string };

  return { token: body.token, sessionId: me.session_id ?? "" };
}

async function pairClient(server: Server, webToken: string) {
  const created = await server.inject({
    method: "POST",
    url: "/api/auth/pairings",
    payload: { client_kind: "vscode-extension" },
  });
  const { code, secret } = parseJson(created.payload) as {
    code: string;
    secret: string;
  };

  await server.inject({
    method: "POST",
    url: "/api/auth/pairings/confirm",
    headers: { authorization: `Bearer ${webToken}` },
    payload: { code },
  });

  const claimed = await server.inject({
    method: "POST",
    url: "/api/auth/pairings/claim",
    payload: { secret },
  });

  return parseJson(claimed.payload) as { token: string };
}

async function exerciseInitialRepoLevels(
  harness: ReturnType<typeof createHarness>,
  pairToken: string,
) {
  const readable = await accessCheck(harness.server, pairToken, "acme/app");
  const unlisted = await accessCheck(harness.server, pairToken, "other/secret");
  const unlistedDetails = await harness.server.inject({
    method: "GET",
    url: "/api/repos/other/secret/github/details",
    headers: { authorization: `Bearer ${pairToken}` },
  });

  harness.github.repoPermissions.set("acme/app", "read");
  const insufficientOnboard = await harness.server.inject({
    method: "POST",
    url: "/api/onboard",
    headers: { authorization: `Bearer ${pairToken}` },
    payload: { repo: "acme/app" },
  });

  return {
    readable,
    unlisted,
    unlistedDetailsStatus: unlistedDetails.statusCode,
    insufficientOnboardStatus: insufficientOnboard.statusCode,
  };
}

async function exerciseFiveMinuteRepoRefresh(
  harness: ReturnType<typeof createHarness>,
  pairToken: string,
) {
  harness.github.installationRepos.splice(
    0,
    harness.github.installationRepos.length,
    { id: 102, full_name: "acme/next" },
  );
  harness.github.installRepoRequests.length = 0;
  vi.advanceTimersByTime(6 * 60_000);

  const staleRepoAfterRefresh = await accessCheck(
    harness.server,
    pairToken,
    "acme/app",
  );
  const addedRepoAfterRefresh = await accessCheck(
    harness.server,
    pairToken,
    "acme/next",
  );

  return {
    staleRepoAfterRefresh,
    addedRepoAfterRefresh,
    refreshedViaPersonToken: harness.github.installRepoRequests.length > 0,
  };
}

async function accessCheck(server: Server, token: string, repo: string) {
  const res = await server.inject({
    method: "GET",
    url: `/api/auth/access?repo=${encodeURIComponent(repo)}`,
    headers: { authorization: `Bearer ${token}` },
  });
  const body = parseJson(res.payload) as { allowed?: boolean };

  return { status: res.statusCode, allowed: body.allowed };
}

async function exerciseMemberRemoval(
  harness: ReturnType<typeof createHarness>,
  webToken: string,
  pairToken: string,
) {
  harness.github.removedMembers.add(ALICE.login);
  vi.advanceTimersByTime(6 * 60_000);

  const pairAfterRemoval = await harness.server.inject({
    method: "GET",
    url: "/api/auth/me",
    headers: { authorization: `Bearer ${pairToken}` },
  });
  const webAfterRemoval = await harness.server.inject({
    method: "GET",
    url: "/api/auth/me",
    headers: { authorization: `Bearer ${webToken}` },
  });

  return {
    pairAfterRemovalStatus: pairAfterRemoval.statusCode,
    webAfterRemovalStatus: webAfterRemoval.statusCode,
  };
}

async function exerciseSignedOutGithubRefusal(
  harness: ReturnType<typeof createHarness>,
  pairToken: string,
) {
  const deniedDetails = await harness.server.inject({
    method: "GET",
    url: "/api/repos/acme/app/github/details",
    headers: { authorization: `Bearer ${pairToken}` },
  });
  const deniedMessage = errorMessageOf(parseJson(deniedDetails.payload));
  const githubCallsWhileSignedOut =
    harness.github.repoDetailsAuthHeaders.length;
  const meWhileSignedOut = await harness.server.inject({
    method: "GET",
    url: "/api/auth/me",
    headers: { authorization: `Bearer ${pairToken}` },
  });

  return {
    isClientRefusal: isClientErrorStatus(deniedDetails.statusCode),
    tellsToSignInOnWeb: /sign\s+in\s+on\s+(?:the\s+)?web/i.test(deniedMessage),
    githubCallsWhileSignedOut,
    meAfterRefusalStatus: meWhileSignedOut.statusCode,
  };
}

function isClientErrorStatus(statusCode: number): boolean {
  return statusCode >= 400 && statusCode < 500;
}

function errorMessageOf(body: unknown): string {
  const record = body as Record<string, unknown>;

  return String(record.error ?? record.message ?? "");
}

function findTokenRow(
  apiTokens: Array<Record<string, unknown>>,
  rawToken: string,
) {
  const hash = createHash("sha256").update(rawToken).digest("hex");

  return apiTokens.find((row) => row.token_hash === hash);
}

function installGithubFetch(github: GithubStubControls): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    const auth = headerValue(init?.headers, "authorization");

    return (
      answerOAuthOrUser(url) ?? answerOrgOrRepo(github, url.pathname, auth)
    );
  }) as typeof fetch;
}

function requestUrl(input: RequestInfo | URL): URL {
  if (typeof input === "string") {
    return new URL(input);
  }

  return input instanceof URL ? input : new URL(input.url);
}

function answerOAuthOrUser(url: URL): Response | null {
  if (url.pathname === "/login/oauth/access_token") {
    return jsonResponse({
      access_token: ALICE.accessToken,
      expires_in: 28800,
      refresh_token: ALICE.refreshToken,
      refresh_token_expires_in: 15897600,
    });
  }

  if (url.pathname === "/user") {
    return jsonResponse({
      id: ALICE.githubId,
      login: ALICE.login,
      name: ALICE.name,
      avatar_url: ALICE.avatarUrl,
    });
  }

  if (url.pathname === `/user/memberships/orgs/${GITHUB_ORG}`) {
    return jsonResponse({ state: "active", role: "member" });
  }

  return null;
}

function answerOrgOrRepo(
  github: GithubStubControls,
  pathname: string,
  auth: string,
): Response {
  if (pathname === `/orgs/${GITHUB_ORG}/memberships/${ALICE.login}`) {
    return answerOrgMembership(github);
  }

  if (pathname === `/user/installations/${INSTALLATION_ID}/repositories`) {
    return answerInstallationRepos(github, auth);
  }

  if (pathname === "/repos/acme/app") {
    github.repoDetailsAuthHeaders.push(auth);

    return jsonResponse({
      description: "Acme app repo",
      default_branch: "main",
      html_url: "https://github.com/acme/app",
    });
  }

  return answerCollaboratorPermission(github, pathname);
}

function answerOrgMembership(github: GithubStubControls): Response {
  return github.removedMembers.has(ALICE.login)
    ? jsonResponse({ message: "Not Found" }, 404)
    : jsonResponse({ state: "active", role: "member" });
}

function answerInstallationRepos(
  github: GithubStubControls,
  auth: string,
): Response {
  github.installRepoRequests.push(auth);

  return jsonResponse({
    total_count: github.installationRepos.length,
    repositories: github.installationRepos.map((repo) => ({
      id: repo.id,
      full_name: repo.full_name,
      owner: { login: repo.full_name.split("/")[0] },
    })),
  });
}

function answerCollaboratorPermission(
  github: GithubStubControls,
  pathname: string,
): Response {
  const permMatch =
    /^\/repos\/([^/]+\/[^/]+)\/collaborators\/([^/]+)\/permission$/.exec(
      pathname,
    );

  if (!permMatch) {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  return jsonResponse({
    permission: github.repoPermissions.get(permMatch[1]) ?? "none",
  });
}

function headerValue(headers: HeadersInit | undefined, name: string): string {
  if (!headers) {
    return "";
  }

  if (headers instanceof Headers) {
    return headers.get(name) ?? "";
  }

  return findHeaderEntry(headers, name);
}

function findHeaderEntry(
  headers: Exclude<HeadersInit, Headers>,
  name: string,
): string {
  const entries = Array.isArray(headers) ? headers : Object.entries(headers);
  const found = entries.find(([key]) => key.toLowerCase() === name);

  return found?.[1] ?? "";
}

function createFakePool(state: PoolState) {
  const pool = makePool();
  const tx = { active: false, staged: cloneState(state) };

  pool.connect.mockImplementation(async () => ({
    query: async (rawSql: string, params: unknown[] = []) =>
      runTxQuery(tx, state, String(rawSql), params),
    release: vi.fn(),
  }));

  pool.query.mockImplementation(
    async (rawSql: string, params: unknown[] = []) =>
      executeSql(state, String(rawSql), params),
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
    tx.staged = cloneState(committed);

    return { rows: [] };
  }

  if (trimmed === "COMMIT") {
    tx.active = false;
    commitState(committed, tx.staged);

    return { rows: [] };
  }

  if (trimmed === "ROLLBACK") {
    tx.active = false;

    return { rows: [] };
  }

  return executeSql(tx.active ? tx.staged : committed, rawSql, params);
}

function cloneState(source: PoolState): PoolState {
  return {
    pairings: source.pairings.map((row) => ({ ...row })),
    apiTokens: source.apiTokens.map((row) => ({ ...row })),
    sessionTokens: source.sessionTokens.map((row) => ({ ...row })),
    handoffs: new Map(
      [...source.handoffs.entries()].map(([k, v]) => [k, { ...v }]),
    ),
    generations: new Map(source.generations),
    repos: source.repos.map((row) => ({ ...row })),
  };
}

function commitState(target: PoolState, source: PoolState): void {
  target.pairings.splice(0, target.pairings.length, ...source.pairings);
  target.apiTokens.splice(0, target.apiTokens.length, ...source.apiTokens);
  target.sessionTokens.splice(
    0,
    target.sessionTokens.length,
    ...source.sessionTokens,
  );
  target.handoffs.clear();

  for (const [k, v] of source.handoffs) {
    target.handoffs.set(k, v);
  }
  target.generations.clear();

  for (const [k, v] of source.generations) {
    target.generations.set(k, v);
  }
}

function executeSql(state: PoolState, rawSql: string, params: unknown[]) {
  const sql = rawSql.replace(/\s+/g, " ").trim();

  if (sql.includes("lore.pairings")) {
    return executePairingsSql(state.pairings, sql, params);
  }

  if (sql.includes("lore.login_handoffs")) {
    return executeHandoffSql(state.handoffs, sql, params);
  }

  if (sql.includes("pipeline.person_generations")) {
    return executeGenerationSql(state.generations, sql, params);
  }

  return executeRepoOrTokenSql(state, sql, params);
}

function executeRepoOrTokenSql(
  state: PoolState,
  sql: string,
  params: unknown[],
) {
  if (sql.includes("lore.repos")) {
    return { rows: state.repos };
  }

  if (isSessionTokenWriteOrLookup(sql)) {
    return executeSessionTokensSql(state, sql, params);
  }

  if (sql.includes("pipeline.api_tokens")) {
    return executeApiTokensSql(state, sql, params);
  }

  return { rows: [] };
}

function isSessionTokenWriteOrLookup(sql: string): boolean {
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

  if (!isReturningHandoffDelete(sql)) {
    return { rows: [] };
  }

  return consumeHandoff(handoffs, String(params[0]));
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

function isReturningHandoffDelete(sql: string): boolean {
  return (
    /DELETE FROM lore\.login_handoffs/i.test(sql) && sql.includes("RETURNING")
  );
}

function consumeHandoff(
  handoffs: Map<string, Record<string, unknown>>,
  hash: string,
) {
  const row = handoffs.get(hash);

  handoffs.delete(hash);

  if (!row) {
    return { rows: [] };
  }

  return { rows: [projectHandoffRow(row)] };
}

function projectHandoffRow(row: Record<string, unknown>) {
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
  state: PoolState,
  sql: string,
  params: unknown[],
) {
  if (/^INSERT/i.test(sql)) {
    const cols = insertColumns(sql, "pipeline.user_session_tokens");

    state.sessionTokens.push(mapColumns(cols, params));

    return { rows: [] };
  }

  if (/^UPDATE/i.test(sql)) {
    return updateSessionToken(state.sessionTokens, params);
  }

  if (/^DELETE/i.test(sql)) {
    return deleteSessionTokens(state, params[0]);
  }

  return selectSessionTokens(state, sql, params);
}

function updateSessionToken(
  sessionTokens: Array<Record<string, unknown>>,
  params: unknown[],
) {
  const row = sessionTokens.find((entry) => entry.token_id === params[0]);

  if (!row) {
    return { rows: [] };
  }
  row.encrypted_tokens = params[1];
  row.access_token_expires_at = params[2];
  row.refresh_token_expires_at = params[3];

  return { rows: [] };
}

function deleteSessionTokens(state: PoolState, rawIds: unknown) {
  const ids = new Set(Array.isArray(rawIds) ? rawIds : [rawIds]);

  state.sessionTokens = state.sessionTokens.filter(
    (entry) => !ids.has(entry.token_id),
  );

  return { rows: [] };
}

function selectSessionTokens(state: PoolState, sql: string, params: unknown[]) {
  if (!sql.includes("JOIN pipeline.api_tokens")) {
    const found = state.sessionTokens.find(
      (entry) => entry.token_id === params[0],
    );

    return { rows: found ? [projectSessionToken(found)] : [] };
  }

  const targetGithubId = Number(params[0]);
  const now = new Date(Date.now());
  const matched = state.sessionTokens.find((entry) => {
    const token = state.apiTokens.find((t) => t.id === entry.token_id);

    return isActivePersonToken(token, targetGithubId, now);
  });

  return { rows: matched ? [projectSessionToken(matched)] : [] };
}

function isActivePersonToken(
  token: Record<string, unknown> | undefined,
  targetGithubId: number,
  now: Date,
): boolean {
  if (!token || Number(token.github_id) !== targetGithubId) {
    return false;
  }

  if (token.revoked_at !== null) {
    return false;
  }

  return !hasTokenExpired(token.expires_at, now);
}

function hasTokenExpired(expiresAt: unknown, now: Date): boolean {
  if (expiresAt === null || expiresAt === undefined) {
    return false;
  }

  return new Date(String(expiresAt)) <= now;
}

function projectSessionToken(row: Record<string, unknown>) {
  return {
    ...row,
    token_id: row.token_id,
    tokenId: row.token_id,
    encrypted_tokens: row.encrypted_tokens,
    encryptedTokens: row.encrypted_tokens,
    accessTokenExpiresAt: row.access_token_expires_at ?? null,
    refreshTokenExpiresAt: row.refresh_token_expires_at ?? null,
    refreshingUntil: row.refreshing_until ?? null,
  };
}

function executeApiTokensSql(state: PoolState, sql: string, params: unknown[]) {
  if (/^INSERT/i.test(sql)) {
    return insertApiTokenRow(state, sql, params);
  }

  if (/^UPDATE/i.test(sql)) {
    return updateApiTokens(state, sql, params);
  }

  return selectApiTokens(state, sql, params);
}

function insertApiTokenRow(state: PoolState, sql: string, params: unknown[]) {
  const cols = insertColumns(sql, "pipeline.api_tokens");
  const now = new Date(Date.now());
  const row: Record<string, unknown> = {
    id: randomUUID(),
    created_at: now,
    repos_refreshed_at: now,
    membership_checked_at: now,
    revoked_at: null,
    expires_at: null,
    ...mapColumns(cols, params),
  };

  state.apiTokens.push(row);

  return { rows: [projectApiToken(state, row)] };
}

function selectApiTokens(state: PoolState, sql: string, params: unknown[]) {
  if (sql.includes("github_id = $1")) {
    return selectPersonApiTokens(state, sql, Number(params[0]));
  }

  const found = state.apiTokens.find(
    (row) => row.token_hash === params[0] || row.id === params[0],
  );

  return { rows: found ? [projectApiToken(state, found)] : [] };
}

function selectPersonApiTokens(
  state: PoolState,
  sql: string,
  githubId: number,
) {
  const rows = state.apiTokens
    .filter((row) => matchesPersonToken(row, githubId, sql))
    .map((row) => projectApiToken(state, row));

  return { rows };
}

function matchesPersonToken(
  row: Record<string, unknown>,
  githubId: number,
  sql: string,
): boolean {
  if (Number(row.github_id) !== githubId) {
    return false;
  }

  return !sql.includes("revoked_at IS NULL") || row.revoked_at === null;
}

function updateApiTokens(state: PoolState, sql: string, params: unknown[]) {
  const now = new Date(Date.now());
  const matched = state.apiTokens.filter((row) =>
    matchesApiTokenWhere(row, sql, params, now),
  );

  for (const row of matched) {
    applyTokenRepoRefresh(row, sql, params, now);
    applyTokenTimestamps(row, sql, now);
  }

  return {
    rows: sql.includes("RETURNING")
      ? matched.map((row) => projectApiToken(state, row))
      : [],
  };
}

function applyTokenRepoRefresh(
  row: Record<string, unknown>,
  sql: string,
  params: unknown[],
  now: Date,
): void {
  if (sql.includes("repos = $2")) {
    row.repos = params[1];
    row.repos_refreshed_at = now;
  }

  if (sql.includes("github_repo_ids = $3")) {
    row.github_repo_ids = params[2];
  }
}

function applyTokenTimestamps(
  row: Record<string, unknown>,
  sql: string,
  now: Date,
): void {
  if (sql.includes("last_used = now()")) {
    row.last_used = now;
  }

  if (sql.includes("membership_checked_at = now()")) {
    row.membership_checked_at = now;
  }

  if (sql.includes("revoked_at = now()")) {
    row.revoked_at = now;
  }
}

function matchesApiTokenWhere(
  row: Record<string, unknown>,
  sql: string,
  params: unknown[],
  now: Date,
): boolean {
  return (
    matchesApiTokenLiveness(row, sql, now) &&
    matchesApiTokenIdentity(row, sql, params[0])
  );
}

function matchesApiTokenLiveness(
  row: Record<string, unknown>,
  sql: string,
  now: Date,
): boolean {
  if (sql.includes("revoked_at IS NULL") && row.revoked_at !== null) {
    return false;
  }

  return !(
    sql.includes("expires_at > now()") && hasTokenExpired(row.expires_at, now)
  );
}

function matchesApiTokenIdentity(
  row: Record<string, unknown>,
  sql: string,
  target: unknown,
): boolean {
  if (sql.includes("WHERE token_hash = $1")) {
    return row.token_hash === target;
  }

  if (sql.includes("WHERE id = $1")) {
    return row.id === target;
  }

  return (
    sql.includes("WHERE github_id = $1") &&
    Number(row.github_id) === Number(target)
  );
}

function projectApiToken(state: PoolState, row: Record<string, unknown>) {
  const ownSession = state.sessionTokens.find(
    (entry) => entry.token_id === row.id,
  );
  const personSession = findPersonSessionToken(state, Number(row.github_id));

  return {
    ...row,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    startedAt: row.created_at,
    ...nullableTokenDates(row),
    ...borrowedTokenFields(ownSession, personSession),
  };
}

function nullableTokenDates(row: Record<string, unknown>) {
  return {
    expiresAt: row.expires_at ?? null,
    revokedAt: row.revoked_at ?? null,
    reposRefreshedAt: row.repos_refreshed_at ?? row.created_at,
  };
}

function findPersonSessionToken(state: PoolState, githubId: number) {
  return state.sessionTokens.find((entry) => {
    const token = state.apiTokens.find((t) => t.id === entry.token_id);

    return isUnrevokedPersonToken(token, githubId);
  });
}

function isUnrevokedPersonToken(
  token: Record<string, unknown> | undefined,
  githubId: number,
): boolean {
  if (!token || Number(token.github_id) !== githubId) {
    return false;
  }

  return token.revoked_at === null;
}

function borrowedTokenFields(
  ownSession: Record<string, unknown> | undefined,
  personSession: Record<string, unknown> | undefined,
) {
  const holder = ownSession ?? personSession;

  return {
    encryptedTokens: encryptedTokensOf(ownSession),
    personEncryptedTokens: encryptedTokensOf(holder),
    storedSessionId: holder?.token_id ?? null,
  };
}

function encryptedTokensOf(
  session: Record<string, unknown> | undefined,
): unknown {
  return session?.encrypted_tokens ?? null;
}

function executePairingsSql(
  pairings: Array<Record<string, unknown>>,
  sql: string,
  params: unknown[],
) {
  const now = new Date(Date.now());

  if (/^INSERT/i.test(sql)) {
    return insertPairingRow(pairings, params, now);
  }

  if (sql.includes("confirmed_at = now()")) {
    return confirmPairingRow(pairings, params, now);
  }

  if (sql.includes("claimed_at = now()")) {
    return claimPairingRow(pairings, params[0], now);
  }

  return selectConfirmedPairingRow(pairings, params[0]);
}

function insertPairingRow(
  pairings: Array<Record<string, unknown>>,
  params: unknown[],
  now: Date,
) {
  const row = {
    id: randomUUID(),
    user_code: params[0],
    secret_hash: params[1],
    client_kind: params[2],
    expires_at: new Date(now.getTime() + 10 * 60_000),
    created_at: now,
    confirmed_at: null,
    confirmed_session_id: null,
    confirmed_github_id: null,
    confirmed_generation: null,
    claimed_at: null,
  };

  pairings.push(row);

  return { rows: [{ expiresAt: row.expires_at }] };
}

function confirmPairingRow(
  pairings: Array<Record<string, unknown>>,
  params: unknown[],
  now: Date,
) {
  const row = pairings.find((entry) =>
    isConfirmablePairing(entry, params[0], now),
  );

  if (!row) {
    return { rows: [] };
  }
  row.confirmed_at = now;
  row.confirmed_session_id = params[1];
  row.confirmed_github_id = params[2];
  row.confirmed_generation = params[3];

  return { rows: [{ id: row.id }] };
}

function isConfirmablePairing(
  entry: Record<string, unknown>,
  code: unknown,
  now: Date,
): boolean {
  return (
    entry.user_code === code &&
    entry.confirmed_at === null &&
    new Date(String(entry.expires_at)) > now
  );
}

function claimPairingRow(
  pairings: Array<Record<string, unknown>>,
  pairingId: unknown,
  now: Date,
) {
  const row = pairings.find(
    (entry) => entry.id === pairingId && entry.claimed_at === null,
  );

  if (!row) {
    return { rows: [] };
  }
  row.claimed_at = now;

  return { rows: [{ id: row.id }] };
}

function selectConfirmedPairingRow(
  pairings: Array<Record<string, unknown>>,
  secretHash: unknown,
) {
  const found = pairings.find((entry) => isClaimablePairing(entry, secretHash));

  if (!found) {
    return { rows: [] };
  }

  return {
    rows: [
      {
        id: found.id,
        confirmedSessionId: found.confirmed_session_id,
        confirmedGithubId: found.confirmed_github_id,
        confirmedGeneration: found.confirmed_generation,
        clientKind: found.client_kind,
      },
    ],
  };
}

function isClaimablePairing(
  entry: Record<string, unknown>,
  secretHash: unknown,
): boolean {
  return (
    entry.secret_hash === secretHash &&
    entry.confirmed_at !== null &&
    entry.claimed_at === null
  );
}

function insertColumns(sql: string, table: string): string[] {
  const idx = sql.indexOf(table);
  const open = sql.indexOf("(", idx + table.length);
  const close = sql.indexOf(")", open + 1);

  return sql
    .slice(open + 1, close)
    .split(",")
    .map((col) => col.trim());
}

function mapColumns(cols: string[], params: unknown[]) {
  const row: Record<string, unknown> = {};

  cols.forEach((col, index) => {
    row[col] = params[index];
  });

  return row;
}

function parseJson(payload: string): unknown {
  return JSON.parse(payload);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
