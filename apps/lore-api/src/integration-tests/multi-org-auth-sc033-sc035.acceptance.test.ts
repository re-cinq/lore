import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "@hapi/hapi";
import pg from "pg";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { buildServer } from "../app/build-server.js";
import { hashToken } from "../work/tokens/mint-token.js";
import { GITHUB_APP_WEBHOOK_PATH } from "../transport/routes/webhooks/webhook-github-app.js";
import { restoreEnv } from "./restore-env.js";

const API_URL = "http://localhost:3001";
const UI_URL = "http://localhost:3000";
const INSTALLATION_PRIMARY = "81001";
const INSTALLATION_SECONDARY = "81002";
const WEBHOOK_SECRET = "sc035-webhook-secret";
const ADMIN_TOKEN = "sc033-sc035-admin-token";
const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const MAX_REVOCATION_SECONDS = 300;

interface RepoRecord {
  id: number;
  fullName: string;
  owner: string;
  name: string;
}

interface PersonFixture {
  githubId: number;
  login: string;
  oauthCode: string;
  accessToken: string;
  refreshToken: string;
  activeOrgs: Set<string>;
  reposByOrg: Map<string, RepoRecord[]>;
}

interface GithubMockState {
  peopleByCode: Map<string, PersonFixture>;
  peopleByToken: Map<string, PersonFixture>;
  peopleByLogin: Map<string, PersonFixture>;
  createdGithubIds: number[];
  nextGithubId: number;
}

const ORG_PRIMARY = "acme-sc033";
const ORG_SECONDARY = "beta-sc033";
const REPO_A1 = `${ORG_PRIMARY}/a-one`;
const REPO_A2 = `${ORG_PRIMARY}/a-two`;
const REPO_B1 = `${ORG_SECONDARY}/b-one`;
const REPO_B2 = `${ORG_SECONDARY}/b-two`;
const REPO_B3 = `${ORG_SECONDARY}/b-three`;

const CATALOG_REPOS: Record<string, RepoRecord> = {
  [REPO_A1]: {
    id: 10101,
    fullName: REPO_A1,
    owner: ORG_PRIMARY,
    name: "a-one",
  },
  [REPO_A2]: {
    id: 10102,
    fullName: REPO_A2,
    owner: ORG_PRIMARY,
    name: "a-two",
  },
  [REPO_B1]: {
    id: 20101,
    fullName: REPO_B1,
    owner: ORG_SECONDARY,
    name: "b-one",
  },
  [REPO_B2]: {
    id: 20102,
    fullName: REPO_B2,
    owner: ORG_SECONDARY,
    name: "b-two",
  },
  [REPO_B3]: {
    id: 20103,
    fullName: REPO_B3,
    owner: ORG_SECONDARY,
    name: "b-three",
  },
};

describe("Multi-organization sign-in and revocation acceptance proofs (SC-033, SC-035)", () => {
  restoreEnv();

  let pool: pg.Pool;
  let server: Server;
  let savedFetch: typeof globalThis.fetch;
  const githubState: GithubMockState = {
    peopleByCode: new Map(),
    peopleByToken: new Map(),
    peopleByLogin: new Map(),
    createdGithubIds: [],
    nextGithubId: 991800,
  };

  beforeAll(async () => {
    savedFetch = globalThis.fetch;
    configureIntegrationEnv();
    pool = createTestPool();
    setPool(pool);
    await seedCatalogRepos(pool);
    server = buildServer(() => pool, 0);
    await server.start();
  }, 30_000);

  beforeEach(async () => {
    githubState.peopleByCode.clear();
    githubState.peopleByToken.clear();
    githubState.peopleByLogin.clear();
    installGithubFetch(githubState);
    await seedInstallations(pool);
  });

  afterAll(async () => {
    globalThis.fetch = savedFetch;
    setPool(null as never);

    if (server) {
      await server.stop();
    }

    await cleanupDatabase(pool, githubState.createdGithubIds);
  }, 30_000);

  it("stores a zero symmetric difference between pipeline.api_tokens.repos and the union of active connected organizations for dual-org and single-org members across sign-in and five-minute refresh", async () => {
    const dualMember = registerPerson(githubState, {
      prefix: "dual",
      orgs: [ORG_PRIMARY, ORG_SECONDARY],
      reposByOrg: {
        [ORG_PRIMARY]: [REPO_A1, REPO_A2],
        [ORG_SECONDARY]: [REPO_B1, REPO_B2],
      },
    });
    const singleMember = registerPerson(githubState, {
      prefix: "single",
      orgs: [ORG_SECONDARY],
      reposByOrg: {
        [ORG_SECONDARY]: [REPO_B1, REPO_B2],
      },
    });
    const outcome = await verifySignInAndRefreshUnion(
      server,
      pool,
      dualMember,
      singleMember,
    );

    expect(outcome).toEqual({
      dualSymmetricDiffAtSignIn: 0,
      dualVisibleRepos: [REPO_A1, REPO_A2, REPO_B1, REPO_B2],
      dualReadPrimaryStatus: 200,
      dualReadSecondaryStatus: 200,
      dualSymmetricDiffAfterRefresh: 0,
      singleSymmetricDiffAtSignIn: 0,
      singleVisibleRepos: [REPO_B1, REPO_B2],
      singleReadSecondaryStatus: 200,
      singleReadPrimaryStatus: 403,
      singleSymmetricDiffAfterRefresh: 0,
    });
  });

  it("refuses a removed repository and a removed organization within 300 seconds counted from repos_refreshed_at while keeping remaining organizations active and serving 0 requests afterward", async () => {
    const dualMember = registerPerson(githubState, {
      prefix: "partial",
      orgs: [ORG_PRIMARY, ORG_SECONDARY],
      reposByOrg: {
        [ORG_PRIMARY]: [REPO_A1],
        [ORG_SECONDARY]: [REPO_B1, REPO_B2],
      },
    });
    const outcome = await verifyPartialRemovals(server, pool, dualMember);

    expect(outcome).toEqual({
      repoRefusedStatus: 403,
      repoWithinWindow: true,
      repoHasRefreshTimestamp: true,
      repoServedAfterRefusal: 0,
      primaryAfterRepoRemovalStatus: 200,
      secondaryRemainingStatus: 200,
      orgRefusedStatus: 403,
      orgWithinWindow: true,
      orgHasRefreshTimestamp: true,
      orgServedAfterRefusal: 0,
      primaryAfterOrgRemovalStatus: 200,
    });
  });

  it("ends all sessions and minted tokens within 300 seconds when a person is removed from every connected organization and serves 0 requests afterward", async () => {
    const member = registerPerson(githubState, {
      prefix: "all-removed",
      orgs: [ORG_PRIMARY, ORG_SECONDARY],
      reposByOrg: {
        [ORG_PRIMARY]: [REPO_A1],
        [ORG_SECONDARY]: [REPO_B1],
      },
    });
    const outcome = await verifyAllOrgsRemoval(server, pool, member);

    expect(outcome).toEqual({
      firstRefusedStatus: 401,
      elapsedWithinWindow: true,
      servedAfterRefusal: 0,
      activeTokens: 0,
      storedSessionTokenRows: 0,
      hasRefreshTimestamp: true,
      revokedWithinWindow: true,
    });
  });

  it("blocks the person and ends all sessions and minted tokens within 300 seconds when their sole connected organization installation is suspended or removed and serves 0 requests afterward", async () => {
    const suspendedOrgMember = registerPerson(githubState, {
      prefix: "sole-suspend",
      orgs: [ORG_SECONDARY],
      reposByOrg: {
        [ORG_SECONDARY]: [REPO_B1],
      },
    });
    const deletedOrgMember = registerPerson(githubState, {
      prefix: "sole-delete",
      orgs: [ORG_PRIMARY],
      reposByOrg: {
        [ORG_PRIMARY]: [REPO_A1],
      },
    });
    const suspendOutcome = await exerciseInstallationStop(server, pool, {
      person: suspendedOrgMember,
      repo: REPO_B1,
      installationId: Number(INSTALLATION_SECONDARY),
      accountLogin: ORG_SECONDARY,
      action: "suspend",
    });
    const deleteOutcome = await exerciseInstallationStop(server, pool, {
      person: deletedOrgMember,
      repo: REPO_A1,
      installationId: Number(INSTALLATION_PRIMARY),
      accountLogin: ORG_PRIMARY,
      action: "deleted",
    });

    expect({
      suspend: suspendOutcome,
      deleted: deleteOutcome,
    }).toEqual({
      suspend: {
        webhookStatus: 202,
        firstRefusedStatus: 401,
        elapsedWithinWindow: true,
        servedAfterRefusal: 0,
        activeTokens: 0,
        storedSessionTokenRows: 0,
        hasRefreshTimestamp: true,
        revokedWithinWindow: true,
      },
      deleted: {
        webhookStatus: 202,
        firstRefusedStatus: 401,
        elapsedWithinWindow: true,
        servedAfterRefusal: 0,
        activeTokens: 0,
        storedSessionTokenRows: 0,
        hasRefreshTimestamp: true,
        revokedWithinWindow: true,
      },
    });
  });
});

function configureIntegrationEnv(): void {
  process.env.LORE_API_URL = API_URL;
  process.env.LORE_UI_URL = UI_URL;
  process.env.GITHUB_ORGS = `${ORG_PRIMARY},${ORG_SECONDARY}`;
  process.env.GITHUB_ORG = ORG_PRIMARY;
  process.env.GITHUB_APP_CLIENT_ID = "sc033-client-id";
  process.env.GITHUB_APP_CLIENT_SECRET = "sc033-client-secret";
  process.env.GITHUB_APP_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.GITHUB_TOKEN = "sc033-app-token";
  process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  process.env.LORE_INGEST_TOKEN = ADMIN_TOKEN;
  delete process.env.GITHUB_APP_INSTALLATION_ID;
  delete process.env.GITHUB_APP_ID;
  delete process.env.GITHUB_APP_PRIVATE_KEY;
  delete process.env.GITHUB_HOST;
}

function createTestPool(): pg.Pool {
  return new pg.Pool({
    host: process.env.LORE_DB_HOST || "localhost",
    port: parseInt(process.env.LORE_DB_PORT || "5432"),
    database: process.env.LORE_DB_NAME || "lore",
    user: process.env.LORE_DB_USER || "lore",
    password: process.env.LORE_DB_PASSWORD || "test",
  });
}

async function seedCatalogRepos(pool: pg.Pool): Promise<void> {
  for (const repo of Object.values(CATALOG_REPOS)) {
    await pool.query(
      `INSERT INTO lore.repos (owner, name, full_name, github_id, onboarding_pr_merged)
         VALUES ($1, $2, $3, $4, true)
         ON CONFLICT (full_name) DO UPDATE SET github_id = EXCLUDED.github_id`,
      [repo.owner, repo.name, repo.fullName, String(repo.id)],
    );
  }
}

async function seedInstallations(pool: pg.Pool): Promise<void> {
  await pool.query(
    `INSERT INTO lore.github_installations
       (installation_id, account_login, account_type, repository_selection, suspended_at)
       VALUES ($1, $2, 'Organization', 'all', NULL),
              ($3, $4, 'Organization', 'all', NULL)
       ON CONFLICT (installation_id) DO UPDATE SET
         account_login = EXCLUDED.account_login,
         account_type = EXCLUDED.account_type,
         repository_selection = EXCLUDED.repository_selection,
         suspended_at = NULL,
         updated_at = now()`,
    [INSTALLATION_PRIMARY, ORG_PRIMARY, INSTALLATION_SECONDARY, ORG_SECONDARY],
  );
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

  await pool.query("DELETE FROM lore.repos WHERE full_name = ANY($1)", [
    Object.keys(CATALOG_REPOS),
  ]);
  await pool.query(
    "DELETE FROM lore.github_installations WHERE installation_id = ANY($1::bigint[])",
    [[INSTALLATION_PRIMARY, INSTALLATION_SECONDARY]],
  );
  await pool.end();
}

function registerPerson(
  githubState: GithubMockState,
  input: {
    prefix: string;
    orgs: string[];
    reposByOrg: Record<string, string[]>;
  },
): PersonFixture {
  githubState.nextGithubId += 1;
  const githubId = githubState.nextGithubId;
  const reposByOrg = new Map<string, RepoRecord[]>();

  for (const [org, repoNames] of Object.entries(input.reposByOrg)) {
    reposByOrg.set(
      org,
      repoNames.map((name) => CATALOG_REPOS[name]),
    );
  }

  const person: PersonFixture = {
    githubId,
    login: `${input.prefix}-${githubId}`,
    oauthCode: `oauth-code-${githubId}`,
    accessToken: `ghu_sc033_${githubId}`,
    refreshToken: `ghr_sc033_${githubId}`,
    activeOrgs: new Set(input.orgs),
    reposByOrg,
  };

  githubState.createdGithubIds.push(githubId);
  githubState.peopleByCode.set(person.oauthCode, person);
  githubState.peopleByToken.set(person.accessToken, person);
  githubState.peopleByLogin.set(person.login, person);

  return person;
}

async function verifySignInAndRefreshUnion(
  server: Server,
  pool: pg.Pool,
  dualMember: PersonFixture,
  singleMember: PersonFixture,
) {
  const dualSignIn = await signInAndInspect(server, pool, dualMember, [
    REPO_A1,
    REPO_A2,
    REPO_B1,
    REPO_B2,
  ]);
  const singleSignIn = await signInAndInspect(server, pool, singleMember, [
    REPO_B1,
    REPO_B2,
  ]);
  const initialReads = await readInitialSignInFiles(
    server,
    dualSignIn.token,
    singleSignIn.token,
  );

  dualMember.reposByOrg.set(ORG_SECONDARY, [
    CATALOG_REPOS[REPO_B1],
    CATALOG_REPOS[REPO_B2],
    CATALOG_REPOS[REPO_B3],
  ]);
  singleMember.reposByOrg.set(ORG_SECONDARY, [
    CATALOG_REPOS[REPO_B1],
    CATALOG_REPOS[REPO_B2],
    CATALOG_REPOS[REPO_B3],
  ]);
  await backdateRefreshAndMembership(pool, dualMember.githubId);
  await backdateRefreshAndMembership(pool, singleMember.githubId);

  return {
    dualSymmetricDiffAtSignIn: dualSignIn.symmetricDiff,
    dualVisibleRepos: dualSignIn.visibleRepos,
    ...initialReads,
    dualSymmetricDiffAfterRefresh: await refreshAndMeasureDiff(
      server,
      pool,
      dualSignIn,
      [REPO_A1, REPO_A2, REPO_B1, REPO_B2, REPO_B3],
    ),
    singleSymmetricDiffAtSignIn: singleSignIn.symmetricDiff,
    singleVisibleRepos: singleSignIn.visibleRepos,
    singleSymmetricDiffAfterRefresh: await refreshAndMeasureDiff(
      server,
      pool,
      singleSignIn,
      [REPO_B1, REPO_B2, REPO_B3],
    ),
  };
}

async function readInitialSignInFiles(
  server: Server,
  dualToken: string,
  singleToken: string,
) {
  const dualReadPrimary = await readGithubFile(server, dualToken, REPO_A1);
  const dualReadSecondary = await readGithubFile(server, dualToken, REPO_B1);
  const singleReadSecondary = await readGithubFile(
    server,
    singleToken,
    REPO_B1,
  );
  const singleReadPrimary = await readGithubFile(server, singleToken, REPO_A1);

  return {
    dualReadPrimaryStatus: dualReadPrimary.statusCode,
    dualReadSecondaryStatus: dualReadSecondary.statusCode,
    singleReadSecondaryStatus: singleReadSecondary.statusCode,
    singleReadPrimaryStatus: singleReadPrimary.statusCode,
  };
}

async function verifyPartialRemovals(
  server: Server,
  pool: pg.Pool,
  dualMember: PersonFixture,
) {
  const session = await completeSignIn(server, pool, dualMember);
  const repoStep = await runRepoRemovalStep(server, pool, dualMember, session);
  const orgStep = await runSecondaryOrgRemovalStep(
    server,
    pool,
    dualMember,
    session,
  );

  return { ...repoStep, ...orgStep };
}

async function runRepoRemovalStep(
  server: Server,
  pool: pg.Pool,
  dualMember: PersonFixture,
  session: { sessionId: string; token: string },
) {
  dualMember.reposByOrg.set(ORG_SECONDARY, [CATALOG_REPOS[REPO_B1]]);
  const repoRemoval = await measureRefusalAfterRemoval(server, pool, {
    githubId: dualMember.githubId,
    token: session.token,
    sessionId: session.sessionId,
    targetRepo: REPO_B2,
  });
  const primaryAfterRepoRemoval = await readGithubFile(
    server,
    session.token,
    REPO_A1,
  );
  const secondaryRemainingAfterRepoRemoval = await readGithubFile(
    server,
    session.token,
    REPO_B1,
  );

  return {
    repoRefusedStatus: repoRemoval.firstStatus,
    repoWithinWindow: repoRemoval.withinWindow,
    repoHasRefreshTimestamp: repoRemoval.hasRefreshTimestamp,
    repoServedAfterRefusal: repoRemoval.servedAfterRefusal,
    primaryAfterRepoRemovalStatus: primaryAfterRepoRemoval.statusCode,
    secondaryRemainingStatus: secondaryRemainingAfterRepoRemoval.statusCode,
  };
}

async function runSecondaryOrgRemovalStep(
  server: Server,
  pool: pg.Pool,
  dualMember: PersonFixture,
  session: { sessionId: string; token: string },
) {
  dualMember.activeOrgs.delete(ORG_SECONDARY);
  dualMember.reposByOrg.delete(ORG_SECONDARY);
  const orgRemoval = await measureRefusalAfterRemoval(server, pool, {
    githubId: dualMember.githubId,
    token: session.token,
    sessionId: session.sessionId,
    targetRepo: REPO_B1,
  });
  const primaryAfterOrgRemoval = await readGithubFile(
    server,
    session.token,
    REPO_A1,
  );

  return {
    orgRefusedStatus: orgRemoval.firstStatus,
    orgWithinWindow: orgRemoval.withinWindow,
    orgHasRefreshTimestamp: orgRemoval.hasRefreshTimestamp,
    orgServedAfterRefusal: orgRemoval.servedAfterRefusal,
    primaryAfterOrgRemovalStatus: primaryAfterOrgRemoval.statusCode,
  };
}

async function verifyAllOrgsRemoval(
  server: Server,
  pool: pg.Pool,
  member: PersonFixture,
) {
  const sessionOne = await completeSignIn(server, pool, member);
  const mintedToken = await mintTokenOverHttp(
    server,
    sessionOne.token,
    "sc035-all-removed-mint",
  );
  const sessionTwo = await completeSignIn(server, pool, member);

  member.activeOrgs.clear();
  member.reposByOrg.clear();

  return measureFullRevocation(server, pool, {
    githubId: member.githubId,
    sessionId: sessionOne.sessionId,
    repo: REPO_A1,
    sessionTokens: [sessionOne.token, sessionTwo.token],
    mintedTokens: [mintedToken],
  });
}

async function signInAndInspect(
  server: Server,
  pool: pg.Pool,
  person: PersonFixture,
  expectedRepos: string[],
) {
  const session = await completeSignIn(server, pool, person);
  const storedRepos = await readStoredRepos(pool, session.sessionId);
  const visibleRepos = await fetchVisibleTestRepos(server, session.token);

  return {
    ...session,
    symmetricDiff: symmetricDifferenceCount(storedRepos, expectedRepos),
    visibleRepos,
  };
}

async function refreshAndMeasureDiff(
  server: Server,
  pool: pg.Pool,
  session: { sessionId: string; token: string },
  expectedRepos: string[],
): Promise<number> {
  const meResponse = await callWithBearer(server, {
    method: "GET",
    url: "/api/auth/me",
    token: session.token,
  });

  enforceTrue(
    meResponse.statusCode === 200,
    Error,
    `refresh /api/auth/me failed: ${meResponse.statusCode} ${meResponse.payload}`,
  );

  const storedRepos = await readStoredRepos(pool, session.sessionId);

  return symmetricDifferenceCount(storedRepos, expectedRepos);
}

async function measureRefusalAfterRemoval(
  server: Server,
  pool: pg.Pool,
  input: {
    githubId: number;
    token: string;
    sessionId: string;
    targetRepo: string;
  },
) {
  await backdateRefreshAndMembership(pool, input.githubId);
  const removalAt = await dbNow(pool);
  const firstResponse = await readGithubFile(
    server,
    input.token,
    input.targetRepo,
  );
  const refusedAt = await dbNow(pool);
  const followUpResponse = await readGithubFile(
    server,
    input.token,
    input.targetRepo,
  );
  const sessionRow = await readSessionTimestamps(pool, input.sessionId);
  const refreshTimestamp = sessionRow.reposRefreshedAt;

  return {
    firstStatus: firstResponse.statusCode,
    withinWindow:
      elapsedSeconds(refusedAt, removalAt) <= MAX_REVOCATION_SECONDS &&
      refreshTimestamp !== null &&
      elapsedSeconds(refreshTimestamp, removalAt) <= MAX_REVOCATION_SECONDS,
    hasRefreshTimestamp: refreshTimestamp !== null,
    servedAfterRefusal: followUpResponse.statusCode === 200 ? 1 : 0,
  };
}

async function exerciseInstallationStop(
  server: Server,
  pool: pg.Pool,
  input: {
    person: PersonFixture;
    repo: string;
    installationId: number;
    accountLogin: string;
    action: "suspend" | "deleted";
  },
) {
  const session = await completeSignIn(server, pool, input.person);
  const mintedToken = await mintTokenOverHttp(
    server,
    session.token,
    `sc035-${input.action}-mint`,
  );
  const webhookResponse = await sendInstallationWebhook(server, {
    action: input.action,
    installationId: input.installationId,
    accountLogin: input.accountLogin,
  });
  const outcome = await measureFullRevocation(server, pool, {
    githubId: input.person.githubId,
    sessionId: session.sessionId,
    repo: input.repo,
    sessionTokens: [session.token],
    mintedTokens: [mintedToken],
  });

  return {
    webhookStatus: webhookResponse.statusCode,
    ...outcome,
  };
}

async function measureFullRevocation(
  server: Server,
  pool: pg.Pool,
  input: {
    githubId: number;
    sessionId: string;
    repo: string;
    sessionTokens: string[];
    mintedTokens: string[];
  },
) {
  await backdateRefreshAndMembership(pool, input.githubId);
  const removalAt = await dbNow(pool);
  const firstRefused = await readGithubFile(
    server,
    input.sessionTokens[0],
    input.repo,
  );
  const refusedAt = await dbNow(pool);
  const afterFollowUps = await probeRevokedCallers(server, {
    sessionTokens: input.sessionTokens,
    mintedTokens: input.mintedTokens,
  });
  const personAudit = await auditRevokedPerson(
    pool,
    input.githubId,
    input.sessionId,
    removalAt,
  );

  return {
    firstRefusedStatus: firstRefused.statusCode,
    elapsedWithinWindow:
      elapsedSeconds(refusedAt, removalAt) <= MAX_REVOCATION_SECONDS,
    servedAfterRefusal: afterFollowUps.servedCount,
    ...personAudit,
  };
}

async function sendInstallationWebhook(
  server: Server,
  input: {
    action: "suspend" | "deleted";
    installationId: number;
    accountLogin: string;
  },
) {
  const payload = JSON.stringify({
    action: input.action,
    installation: {
      id: input.installationId,
      account: { login: input.accountLogin, type: "Organization" },
      repository_selection: "all",
      suspended_at: input.action === "suspend" ? "2026-11-29T12:00:00Z" : null,
    },
  });
  const signature = createHmac("sha256", WEBHOOK_SECRET)
    .update(payload)
    .digest("hex");

  return server.inject({
    method: "POST",
    url: GITHUB_APP_WEBHOOK_PATH,
    headers: {
      "content-type": "application/json",
      "x-github-event": "installation",
      "x-hub-signature-256": `sha256=${signature}`,
    },
    payload,
  });
}

async function completeSignIn(
  server: Server,
  pool: pg.Pool,
  person: PersonFixture,
) {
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

  const token = (redeemResponse.result as { token: string }).token;
  const { rows } = await pool.query<{ id: string }>(
    "SELECT id FROM pipeline.api_tokens WHERE token_hash = $1",
    [hashToken(token)],
  );

  return { sessionId: rows[0].id, token };
}

async function mintTokenOverHttp(
  server: Server,
  sessionToken: string,
  name: string,
): Promise<string> {
  const response = await server.inject({
    method: "POST",
    url: "/api/tokens",
    headers: { authorization: `Bearer ${sessionToken}` },
    payload: { name, scopes: ["read"] },
  });

  enforceTrue(
    response.statusCode === 201,
    Error,
    `mint failed for ${name}: ${response.statusCode} ${response.payload}`,
  );

  return (response.result as { token: string }).token;
}

async function fetchVisibleTestRepos(
  server: Server,
  token: string,
): Promise<string[]> {
  const response = await callWithBearer(server, {
    method: "GET",
    url: "/api/repos",
    token,
  });

  enforceTrue(
    response.statusCode === 200,
    Error,
    `GET /api/repos failed: ${response.statusCode} ${response.payload}`,
  );

  const rows = (response.result as { repos: Array<{ full_name: string }> })
    .repos;
  const known = new Set(Object.keys(CATALOG_REPOS));

  return rows
    .map((repo) => repo.full_name)
    .filter((name) => known.has(name))
    .sort();
}

function readGithubFile(server: Server, token: string, repo: string) {
  return callWithBearer(server, {
    method: "GET",
    url: `/api/repos/${repo}/github/file?path=README.md`,
    token,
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

async function probeRevokedCallers(
  server: Server,
  callers: { sessionTokens: string[]; mintedTokens: string[] },
): Promise<{ servedCount: number }> {
  let servedCount = 0;

  for (const token of callers.sessionTokens) {
    const meResponse = await callWithBearer(server, {
      method: "GET",
      url: "/api/auth/me",
      token,
    });

    if (meResponse.statusCode === 200) {
      servedCount += 1;
    }
  }

  for (const token of callers.mintedTokens) {
    const reposResponse = await callWithBearer(server, {
      method: "GET",
      url: "/api/repos",
      token,
    });

    if (reposResponse.statusCode === 200) {
      servedCount += 1;
    }
  }

  return { servedCount };
}

async function backdateRefreshAndMembership(
  pool: pg.Pool,
  githubId: number,
): Promise<void> {
  await pool.query(
    `UPDATE pipeline.api_tokens
       SET repos_refreshed_at = now() - interval '5 minutes 1 second',
           membership_checked_at = now() - interval '5 minutes 1 second',
           created_at = now() - interval '6 minutes'
       WHERE github_id = $1`,
    [githubId],
  );
}

async function dbNow(pool: pg.Pool): Promise<Date> {
  const { rows } = await pool.query<{ now: Date }>("SELECT now() AS now");

  return rows[0].now;
}

async function readStoredRepos(
  pool: pg.Pool,
  sessionId: string,
): Promise<string[]> {
  const { rows } = await pool.query<{ repos: string[] }>(
    "SELECT repos FROM pipeline.api_tokens WHERE id = $1",
    [sessionId],
  );

  return rows[0]?.repos ?? [];
}

async function readSessionTimestamps(pool: pg.Pool, sessionId: string) {
  const { rows } = await pool.query<{
    reposRefreshedAt: Date | null;
    revokedAt: Date | null;
  }>(
    `SELECT repos_refreshed_at AS "reposRefreshedAt", revoked_at AS "revokedAt"
       FROM pipeline.api_tokens WHERE id = $1`,
    [sessionId],
  );

  return rows[0];
}

async function auditRevokedPerson(
  pool: pg.Pool,
  githubId: number,
  sessionId: string,
  removalAt: Date,
) {
  const tokenStats = await pool.query<{
    active_tokens: string;
    stored_rows: string;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE revoked_at IS NULL)::text AS active_tokens,
       (SELECT COUNT(*)::text FROM pipeline.user_session_tokens ust
         JOIN pipeline.api_tokens t ON t.id = ust.token_id
         WHERE t.github_id = $1) AS stored_rows
       FROM pipeline.api_tokens
       WHERE github_id = $1`,
    [githubId],
  );
  const sessionRow = await readSessionTimestamps(pool, sessionId);
  const stats = tokenStats.rows[0];
  const revokedAt = sessionRow.revokedAt;

  return {
    activeTokens: Number(stats.active_tokens),
    storedSessionTokenRows: Number(stats.stored_rows),
    hasRefreshTimestamp: sessionRow.reposRefreshedAt !== null,
    revokedWithinWindow:
      revokedAt !== null &&
      elapsedSeconds(revokedAt, removalAt) <= MAX_REVOCATION_SECONDS,
  };
}

function symmetricDifferenceCount(
  stored: string[],
  expected: string[],
): number {
  const storedSet = new Set(stored.map((name) => name.toLowerCase()));
  const expectedSet = new Set(expected.map((name) => name.toLowerCase()));
  const onlyStored = [...storedSet].filter((name) => !expectedSet.has(name));
  const onlyExpected = [...expectedSet].filter((name) => !storedSet.has(name));

  return onlyStored.length + onlyExpected.length;
}

function elapsedSeconds(later: Date, earlier: Date): number {
  return (later.getTime() - earlier.getTime()) / 1000;
}

function installGithubFetch(githubState: GithubMockState): void {
  globalThis.fetch = (async (input: string | URL | Request, init) => {
    const url = String(input);

    if (url === "https://github.com/login/oauth/access_token") {
      return exchangeOAuthCode(githubState, init);
    }

    return handleGithubApi(githubState, url, init);
  }) as typeof fetch;
}

function exchangeOAuthCode(
  githubState: GithubMockState,
  init: RequestInit | undefined,
): Response {
  const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, string>;
  const person = githubState.peopleByCode.get(body.code);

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
  githubState: GithubMockState,
  url: string,
  init: RequestInit | undefined,
): Response {
  const caller = callerFromHeaders(githubState, init?.headers);

  if (url === "https://api.github.com/user" && caller) {
    return Response.json({
      id: caller.githubId,
      login: caller.login,
      name: caller.login,
      avatar_url: "",
    });
  }

  return dispatchGithubEndpoint(githubState, url, caller);
}

function dispatchGithubEndpoint(
  githubState: GithubMockState,
  url: string,
  caller: PersonFixture | undefined,
): Response {
  return (
    membershipResponse(githubState, url, caller) ??
    installationReposResponse(url, caller) ??
    repoContentResponse(url, caller) ??
    new Response(`unexpected url: ${url}`, { status: 404 })
  );
}

function callerFromHeaders(
  githubState: GithubMockState,
  headers: HeadersInit | undefined,
): PersonFixture | undefined {
  const auth = new Headers(headers).get("authorization") ?? "";
  const bearer = auth.replace(/^Bearer\s+/i, "");

  return githubState.peopleByToken.get(bearer);
}

function membershipResponse(
  githubState: GithubMockState,
  url: string,
  caller: PersonFixture | undefined,
): Response | null {
  return (
    userMembershipResponse(url, caller) ??
    appMembershipResponse(githubState, url)
  );
}

function userMembershipResponse(
  url: string,
  caller: PersonFixture | undefined,
): Response | null {
  const userPrefix = "https://api.github.com/user/memberships/orgs/";

  if (!url.startsWith(userPrefix)) {
    return null;
  }

  const org = decodeURIComponent(url.slice(userPrefix.length)).toLowerCase();

  return caller && caller.activeOrgs.has(org)
    ? activeMembershipResponse()
    : removedMembershipResponse();
}

function appMembershipResponse(
  githubState: GithubMockState,
  url: string,
): Response | null {
  const appMatch =
    /^https:\/\/api\.github\.com\/orgs\/([^/]+)\/memberships\/([^/]+)$/.exec(
      url,
    );

  if (!appMatch) {
    return null;
  }

  const org = decodeURIComponent(appMatch[1]).toLowerCase();
  const login = decodeURIComponent(appMatch[2]);
  const person = githubState.peopleByLogin.get(login);

  return person && person.activeOrgs.has(org)
    ? activeMembershipResponse()
    : removedMembershipResponse();
}

function installationReposResponse(
  url: string,
  caller: PersonFixture | undefined,
): Response | null {
  const match =
    /^https:\/\/api\.github\.com\/user\/installations\/([^/]+)\/repositories/.exec(
      url,
    );

  if (!match) {
    return null;
  }

  const org = orgForInstallation(decodeURIComponent(match[1]));

  if (!caller || !org || !caller.activeOrgs.has(org)) {
    return Response.json({ message: "Not Found" }, { status: 404 });
  }

  const repos = (caller.reposByOrg.get(org) ?? []).map((repo) => ({
    id: repo.id,
    full_name: repo.fullName,
    owner: { login: repo.owner },
  }));

  return Response.json({ repositories: repos });
}

function repoContentResponse(
  url: string,
  caller: PersonFixture | undefined,
): Response | null {
  const match =
    /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/contents\//.exec(url);

  if (!match) {
    return null;
  }

  const repoName = decodeURIComponent(match[1]).toLowerCase();
  const hasAccess =
    caller &&
    [...caller.reposByOrg.values()]
      .flat()
      .some((repo) => repo.fullName.toLowerCase() === repoName);

  if (!hasAccess) {
    return Response.json({ message: "Not Found" }, { status: 404 });
  }

  return Response.json({
    type: "file",
    content: Buffer.from(`ok ${repoName}`).toString("base64"),
  });
}

function orgForInstallation(installationId: string): string | null {
  if (installationId === INSTALLATION_PRIMARY) {
    return ORG_PRIMARY;
  }

  if (installationId === INSTALLATION_SECONDARY) {
    return ORG_SECONDARY;
  }

  return null;
}

function removedMembershipResponse(): Response {
  return Response.json({ message: "Not Found" }, { status: 404 });
}

function activeMembershipResponse(): Response {
  return Response.json({ state: "active", role: "member" });
}
