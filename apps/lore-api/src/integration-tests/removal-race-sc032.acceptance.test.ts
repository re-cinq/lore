import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "@hapi/hapi";
import pg from "pg";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { buildServer } from "../app/build-server.js";
import { hashToken } from "../work/tokens/mint-token.js";
import { restoreEnv } from "./restore-env.js";

const API_URL = "http://localhost:3001";
const UI_URL = "http://localhost:3000";
const GITHUB_ORG = "acme";
const REPO = "acme/sc032-repo";
const INSTALLATION_ID = "42";
const ADMIN_TOKEN = "sc032-admin-token";
const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const LOCK_HOLD_MS = 120;

interface PersonFixture {
  githubId: number;
  login: string;
  oauthCode: string;
  accessToken: string;
  refreshToken: string;
}

interface GithubMockState {
  peopleByCode: Map<string, PersonFixture>;
  peopleByToken: Map<string, PersonFixture>;
  removedLogins: Set<string>;
  createdGithubIds: number[];
  nextGithubId: number;
}

describe("Sign-in and token-minting race against removal (SC-032)", () => {
  restoreEnv();

  let pool: pg.Pool;
  let server: Server;
  let savedFetch: typeof globalThis.fetch;
  const state: GithubMockState = {
    peopleByCode: new Map(),
    peopleByToken: new Map(),
    removedLogins: new Set(),
    createdGithubIds: [],
    nextGithubId: 990800,
  };

  beforeAll(async () => {
    savedFetch = globalThis.fetch;
    configureIntegrationEnv();
    pool = createTestPool();
    setPool(pool);
    server = buildServer(() => pool, 0);
    await server.start();
  }, 30_000);

  beforeEach(() => {
    state.peopleByCode.clear();
    state.peopleByToken.clear();
    state.removedLogins.clear();
    installGithubFetch(state);
  });

  afterAll(async () => {
    globalThis.fetch = savedFetch;
    setPool(null as never);

    if (server) {
      await server.stop();
    }

    await cleanupDatabase(pool, state.createdGithubIds);
  }, 30_000);

  it("leaves a person with no active session when sign-in finishes concurrently with or after the person is found removed", async () => {
    const actors = await setupSignInActors(server, pool, state);

    state.removedLogins.add(actors.alice.login);
    const [concurrentRedeem, staleProbe] = await Promise.all([
      server.inject({
        method: "POST",
        url: "/api/auth/redeem",
        payload: { code: actors.concurrentCode },
      }),
      callWithBearer(server, {
        method: "GET",
        url: "/api/repos",
        token: actors.staleMinted,
      }),
    ]);
    const lateRedeem = await server.inject({
      method: "POST",
      url: "/api/auth/redeem",
      payload: { code: actors.lateCode },
    });
    const concurrentToken = extractToken(concurrentRedeem);
    const concurrentMe = concurrentToken
      ? await callWithBearer(server, {
          method: "GET",
          url: "/api/auth/me",
          token: concurrentToken,
        })
      : null;
    const firstSessionMe = await callWithBearer(server, {
      method: "GET",
      url: "/api/auth/me",
      token: actors.firstSession,
    });
    const aliceRows = await countPersonRows(pool, actors.alice.githubId);
    const bobRepos = await callWithBearer(server, {
      method: "GET",
      url: "/api/repos",
      token: actors.bobToken,
    });

    expect({
      staleProbeStatus: staleProbe.statusCode,
      lateRedeemStatus: lateRedeem.statusCode,
      concurrentUsableStatus: concurrentMe?.statusCode ?? 401,
      firstSessionStatus: firstSessionMe.statusCode,
      aliceActiveTokens: aliceRows.activeTokens,
      aliceGeneration: aliceRows.generation,
      bobReposStatus: bobRepos.statusCode,
    }).toEqual({
      staleProbeStatus: 401,
      lateRedeemStatus: 401,
      concurrentUsableStatus: 401,
      firstSessionStatus: 401,
      aliceActiveTokens: 0,
      aliceGeneration: 1,
      bobReposStatus: 200,
    });
  });

  it("leaves a person with no active session and no active minted token when POST /api/tokens runs at the moment the person is found removed", async () => {
    const actors = await setupMintActors(server, pool, state);

    state.removedLogins.add(actors.alice.login);
    state.removedLogins.add(actors.carol.login);

    const [concurrentMint, staleProbe, carolStaleMint] = await Promise.all([
      mintTokenRequest(server, actors.aliceSession, "alice-race-mint"),
      callWithBearer(server, {
        method: "GET",
        url: "/api/repos",
        token: actors.staleMinted,
      }),
      mintTokenRequest(server, actors.carolSession, "carol-stale-mint"),
    ]);
    const mintedToken = extractToken(concurrentMint);
    const mintedUse = mintedToken
      ? await callWithBearer(server, {
          method: "GET",
          url: "/api/repos",
          token: mintedToken,
        })
      : null;
    const aliceSessionMe = await callWithBearer(server, {
      method: "GET",
      url: "/api/auth/me",
      token: actors.aliceSession,
    });
    const aliceRows = await countPersonRows(pool, actors.alice.githubId);
    const carolRows = await countPersonRows(pool, actors.carol.githubId);
    const bobMe = await callWithBearer(server, {
      method: "GET",
      url: "/api/auth/me",
      token: actors.bobSession,
    });

    expect({
      staleProbeStatus: staleProbe.statusCode,
      mintedUsableStatus: mintedUse?.statusCode ?? 401,
      aliceSessionStatus: aliceSessionMe.statusCode,
      aliceActiveTokens: aliceRows.activeTokens,
      carolMintStatus: carolStaleMint.statusCode,
      carolActiveTokens: carolRows.activeTokens,
      bobMeStatus: bobMe.statusCode,
    }).toEqual({
      staleProbeStatus: 401,
      mintedUsableStatus: 401,
      aliceSessionStatus: 401,
      aliceActiveTokens: 0,
      carolMintStatus: 401,
      carolActiveTokens: 0,
      bobMeStatus: 200,
    });
  });

  it("blocks concurrent sign-in and token mint on the person's PostgreSQL advisory lock until removal commits, then rejects both with 401 and writes no active row", async () => {
    const alice = registerPerson(state, "alice-lock");
    const aliceSession = await completeSignIn(server, alice);
    const pendingCode = await startCallbackForCode(server, alice);

    await refreshSessionCheck(pool, aliceSession);
    const settled = { redeem: false, mint: false };
    const { redeemOutcome, mintOutcome, blockedWhileLocked } =
      await raceAgainstHeldRemovalLock(pool, alice.githubId, async () => {
        const redeemPromise = server
          .inject({
            method: "POST",
            url: "/api/auth/redeem",
            payload: { code: pendingCode },
          })
          .then((response) => {
            settled.redeem = true;

            return response;
          });
        const mintPromise = mintTokenRequest(
          server,
          aliceSession,
          "alice-locked-mint",
        ).then((response) => {
          settled.mint = true;

          return response;
        });

        await delayMs(LOCK_HOLD_MS);
        const blocked = { redeem: !settled.redeem, mint: !settled.mint };

        return { redeemPromise, mintPromise, blocked };
      });
    const rowsAfter = await countPersonRows(pool, alice.githubId);

    expect({
      blockedWhileLocked,
      redeemStatus: redeemOutcome.statusCode,
      mintStatus: mintOutcome.statusCode,
      activeTokens: rowsAfter.activeTokens,
      totalTokens: rowsAfter.totalTokens,
      storedSessionTokenRows: rowsAfter.storedSessionTokenRows,
      generation: rowsAfter.generation,
    }).toEqual({
      blockedWhileLocked: { redeem: true, mint: true },
      redeemStatus: 401,
      mintStatus: 401,
      activeTokens: 0,
      totalTokens: 1,
      storedSessionTokenRows: 1,
      generation: 1,
    });
  });
});

function configureIntegrationEnv(): void {
  process.env.LORE_API_URL = API_URL;
  process.env.LORE_UI_URL = UI_URL;
  process.env.GITHUB_ORG = GITHUB_ORG;
  process.env.GITHUB_APP_CLIENT_ID = "sc032-client-id";
  process.env.GITHUB_APP_CLIENT_SECRET = "sc032-client-secret";
  process.env.GITHUB_APP_INSTALLATION_ID = INSTALLATION_ID;
  process.env.GITHUB_TOKEN = "sc032-app-token";
  process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  process.env.LORE_INGEST_TOKEN = ADMIN_TOKEN;
  delete process.env.GITHUB_APP_ID;
  delete process.env.GITHUB_APP_PRIVATE_KEY;
  delete process.env.GITHUB_HOST;
}

function createTestPool(): pg.Pool {
  return new pg.Pool({
    host: process.env.LORE_DB_HOST || "localhost",
    port: parseInt(process.env.LORE_DB_PORT || "5432"),
    database: process.env.LORE_DB_NAME || "lore_test",
    user: process.env.LORE_DB_USER || "lore",
    password: process.env.LORE_DB_PASSWORD || "test",
  });
}

async function cleanupDatabase(
  pool: pg.Pool | undefined,
  githubIds: number[],
): Promise<void> {
  if (!pool) {
    return;
  }

  if (githubIds.length > 0) {
    await pool.query(
      "DELETE FROM pipeline.api_tokens WHERE github_id = ANY($1)",
      [githubIds],
    );
    await pool.query(
      "DELETE FROM pipeline.person_generations WHERE github_id = ANY($1)",
      [githubIds],
    );
  }
  await pool.end();
}

async function setupSignInActors(
  server: Server,
  pool: pg.Pool,
  state: GithubMockState,
) {
  const alice = registerPerson(state, "alice");
  const bob = registerPerson(state, "bob");
  const firstSession = await completeSignIn(server, alice);
  const staleMinted = await mintTokenOverHttp(
    server,
    firstSession,
    "alice-stale-token",
  );
  const bobSession = await completeSignIn(server, bob);
  const bobToken = await mintTokenOverHttp(server, bobSession, "bob-token");
  const concurrentCode = await startCallbackForCode(server, alice);
  const lateCode = await startCallbackForCode(server, alice);

  await makeTokensStale(pool, alice.githubId);

  return {
    alice,
    firstSession,
    staleMinted,
    bobToken,
    concurrentCode,
    lateCode,
  };
}

async function setupMintActors(
  server: Server,
  pool: pg.Pool,
  state: GithubMockState,
) {
  const alice = registerPerson(state, "alice-mint");
  const bob = registerPerson(state, "bob-mint");
  const carol = registerPerson(state, "carol-mint");
  const aliceSession = await completeSignIn(server, alice);
  const staleMinted = await mintTokenOverHttp(
    server,
    aliceSession,
    "alice-old-token",
  );
  const bobSession = await completeSignIn(server, bob);
  const carolSession = await completeSignIn(server, carol);

  await backdateTokenCheck(pool, staleMinted);
  await refreshSessionCheck(pool, aliceSession);
  await backdateTokenCheck(pool, carolSession);

  return { alice, aliceSession, staleMinted, bobSession, carol, carolSession };
}

function registerPerson(state: GithubMockState, prefix: string): PersonFixture {
  state.nextGithubId += 1;
  const githubId = state.nextGithubId;
  const person: PersonFixture = {
    githubId,
    login: `${prefix}-${githubId}`,
    oauthCode: `oauth-code-${githubId}`,
    accessToken: `ghu_sc032_${githubId}`,
    refreshToken: `ghr_sc032_${githubId}`,
  };

  state.createdGithubIds.push(githubId);
  state.peopleByCode.set(person.oauthCode, person);
  state.peopleByToken.set(person.accessToken, person);

  return person;
}

async function startCallbackForCode(
  server: Server,
  person: PersonFixture,
): Promise<string> {
  const loginResponse = await server.inject({
    method: "GET",
    url: `/api/auth/login?return=${encodeURIComponent(`${UI_URL}/inbox`)}`,
  });
  const oauthState =
    new URL(String(loginResponse.headers.location)).searchParams.get("state") ??
    "";
  const callbackResponse = await server.inject({
    method: "GET",
    url: `/api/auth/callback?code=${encodeURIComponent(person.oauthCode)}&state=${encodeURIComponent(oauthState)}`,
  });
  const redeemCode =
    new URL(String(callbackResponse.headers.location)).searchParams.get(
      "code",
    ) ?? "";

  enforceTrue(
    redeemCode.length > 0,
    Error,
    `callback gave no redeem code for ${person.login}: ${String(callbackResponse.headers.location)}`,
  );

  return redeemCode;
}

async function completeSignIn(
  server: Server,
  person: PersonFixture,
): Promise<string> {
  const redeemCode = await startCallbackForCode(server, person);
  const redeemResponse = await server.inject({
    method: "POST",
    url: "/api/auth/redeem",
    payload: { code: redeemCode },
  });

  enforceTrue(
    redeemResponse.statusCode === 200,
    Error,
    `redeem failed for ${person.login}: ${redeemResponse.statusCode} ${redeemResponse.payload}`,
  );

  return (redeemResponse.result as { token: string }).token;
}

async function mintTokenOverHttp(
  server: Server,
  sessionToken: string,
  name: string,
): Promise<string> {
  const response = await mintTokenRequest(server, sessionToken, name);

  enforceTrue(
    response.statusCode === 201,
    Error,
    `mint failed for ${name}: ${response.statusCode} ${response.payload}`,
  );

  return (response.result as { token: string }).token;
}

function mintTokenRequest(server: Server, sessionToken: string, name: string) {
  return server.inject({
    method: "POST",
    url: "/api/tokens",
    headers: { authorization: `Bearer ${sessionToken}` },
    payload: { name, scopes: ["read"] },
  });
}

function callWithBearer(
  server: Server,
  options: { method: "GET" | "POST"; url: string; token: string },
) {
  return server.inject({
    method: options.method,
    url: options.url,
    headers: { authorization: `Bearer ${options.token}` },
  });
}

function extractToken(response: {
  statusCode: number;
  result?: unknown;
}): string | null {
  if (response.statusCode !== 200 && response.statusCode !== 201) {
    return null;
  }

  return (response.result as { token?: string } | null)?.token ?? null;
}

async function makeTokensStale(pool: pg.Pool, githubId: number): Promise<void> {
  await pool.query(
    `UPDATE pipeline.api_tokens
       SET membership_checked_at = now() - interval '6 minutes',
           created_at = now() - interval '7 minutes'
       WHERE github_id = $1`,
    [githubId],
  );
}

async function backdateTokenCheck(pool: pg.Pool, token: string): Promise<void> {
  await pool.query(
    `UPDATE pipeline.api_tokens
       SET membership_checked_at = now() - interval '6 minutes',
           created_at = now() - interval '7 minutes'
       WHERE token_hash = $1`,
    [hashToken(token)],
  );
}

async function refreshSessionCheck(
  pool: pg.Pool,
  token: string,
): Promise<void> {
  await pool.query(
    `UPDATE pipeline.api_tokens
       SET membership_checked_at = now(), repos_refreshed_at = now()
       WHERE token_hash = $1`,
    [hashToken(token)],
  );
}

async function countPersonRows(pool: pg.Pool, githubId: number) {
  const tokenStats = await pool.query<{
    active_tokens: string;
    total_tokens: string;
    stored_rows: string;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE revoked_at IS NULL)::text AS active_tokens,
       COUNT(*)::text AS total_tokens,
       (SELECT COUNT(*)::text FROM pipeline.user_session_tokens ust
         JOIN pipeline.api_tokens t ON t.id = ust.token_id
         WHERE t.github_id = $1) AS stored_rows
       FROM pipeline.api_tokens
       WHERE github_id = $1`,
    [githubId],
  );
  const generationRows = await pool.query<{ generation: number }>(
    `SELECT generation FROM pipeline.person_generations WHERE github_id = $1`,
    [githubId],
  );
  const stats = tokenStats.rows[0];

  return {
    activeTokens: Number(stats.active_tokens),
    totalTokens: Number(stats.total_tokens),
    storedSessionTokenRows: Number(stats.stored_rows),
    generation: generationRows.rows[0]?.generation ?? 0,
  };
}

async function raceAgainstHeldRemovalLock<T>(
  pool: pg.Pool,
  githubId: number,
  launchContenders: () => Promise<{
    redeemPromise: Promise<T>;
    mintPromise: Promise<T>;
    blocked: { redeem: boolean; mint: boolean };
  }>,
) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [githubId]);

    const { redeemPromise, mintPromise, blocked } = await launchContenders();

    await client.query(
      `INSERT INTO pipeline.person_generations (github_id, generation)
         VALUES ($1, 1)
         ON CONFLICT (github_id) DO UPDATE SET generation = pipeline.person_generations.generation + 1`,
      [githubId],
    );
    await client.query(
      `UPDATE pipeline.api_tokens SET revoked_at = now()
         WHERE github_id = $1 AND revoked_at IS NULL`,
      [githubId],
    );

    await client.query("COMMIT");
    const [redeemOutcome, mintOutcome] = await Promise.all([
      redeemPromise,
      mintPromise,
    ]);

    return { redeemOutcome, mintOutcome, blockedWhileLocked: blocked };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function installGithubFetch(state: GithubMockState): void {
  globalThis.fetch = (async (input: string | URL | Request, init) => {
    const url = String(input);

    if (url === "https://github.com/login/oauth/access_token") {
      return exchangeOAuthCode(state, init);
    }

    return handleGithubApi(state, url, init);
  }) as typeof fetch;
}

function exchangeOAuthCode(
  state: GithubMockState,
  init: RequestInit | undefined,
): Response {
  const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, string>;
  const person = state.peopleByCode.get(body.code);

  if (!person) {
    return Response.json({ error: "bad_verification_code" }, { status: 400 });
  }

  return Response.json({
    access_token: person.accessToken,
    expires_in: 28800,
    refresh_token: person.refreshToken,
    refresh_token_expires_in: 15897600,
    token_type: "bearer",
  });
}

function handleGithubApi(
  state: GithubMockState,
  url: string,
  init: RequestInit | undefined,
): Response {
  const caller = callerFromHeaders(state, init?.headers);

  if (url === "https://api.github.com/user" && caller) {
    return Response.json({
      id: caller.githubId,
      login: caller.login,
      name: caller.login,
      avatar_url: "",
    });
  }

  const membership = membershipResponse(state, url, caller);

  if (membership) {
    return membership;
  }

  if (
    url.startsWith(
      `https://api.github.com/user/installations/${INSTALLATION_ID}/repositories`,
    )
  ) {
    return Response.json({ repositories: [{ full_name: REPO }] });
  }

  return new Response(`unexpected url: ${url}`, { status: 404 });
}

function callerFromHeaders(
  state: GithubMockState,
  headers: HeadersInit | undefined,
): PersonFixture | undefined {
  const auth = new Headers(headers).get("authorization") ?? "";
  const bearer = auth.replace(/^Bearer\s+/i, "");

  return state.peopleByToken.get(bearer);
}

function membershipResponse(
  state: GithubMockState,
  url: string,
  caller: PersonFixture | undefined,
): Response | null {
  if (url === `https://api.github.com/user/memberships/orgs/${GITHUB_ORG}`) {
    return caller && !state.removedLogins.has(caller.login)
      ? activeMembershipResponse()
      : removedMembershipResponse();
  }

  const appMembershipPrefix = `https://api.github.com/orgs/${GITHUB_ORG}/memberships/`;

  if (url.startsWith(appMembershipPrefix)) {
    const login = decodeURIComponent(url.slice(appMembershipPrefix.length));

    return state.removedLogins.has(login)
      ? removedMembershipResponse()
      : activeMembershipResponse();
  }

  return null;
}

function removedMembershipResponse(): Response {
  return Response.json({ message: "Not Found" }, { status: 404 });
}

function activeMembershipResponse(): Response {
  return Response.json({ state: "active", role: "member" });
}
