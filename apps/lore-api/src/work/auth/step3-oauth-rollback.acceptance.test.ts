import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { UserGrant } from "@re-cinq/lore-shared/models/login-handoff.js";
import {
  exchangeCode,
  fetchOrgRole,
  fetchUserRepos,
  fetchViewer,
} from "../../outbound/github-user-client.js";
import { mintApiToken } from "../tokens/mint-token.js";
import { authorizeUrl, redeemRedirect, SESSION_SCOPES } from "./login-grant.js";
import { memoryLoginHandoffs, type LoginHandoffs } from "./login-handoffs.js";
import { runRollbackCleanup } from "./rollback-cleanup.js";
import { runUpgradeCheck } from "./upgrade-check.js";

const COMPLETE_STEP3_ENV: Record<string, string> = {
  GITHUB_APP_ID: "12345",
  GITHUB_APP_PRIVATE_KEY: "not-needed-when-oauth-missing",
  GITHUB_APP_INSTALLATION_ID: "42",
  GITHUB_APP_CLIENT_ID: "Iv1.app-client",
  GITHUB_APP_CLIENT_SECRET: "app-client-secret",
  LORE_USER_TOKEN_ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
  GITHUB_APP_WEBHOOK_SECRET: "app-webhook-secret",
  GITHUB_OAUTH_CLIENT_ID: "oauth-client-id",
  GITHUB_OAUTH_CLIENT_SECRET: "oauth-client-secret",
  GITHUB_ORG: "acme",
};

const KUBE_TOKEN = "kube-sa-token-step3-rollback";
const FIXED_NOW_ISO = "2026-11-24T12:00:00.000Z";
const FIXED_NOW_MS = Date.parse(FIXED_NOW_ISO);
const RETURN_URL = "https://lore.example/repos";
const CALLBACK_URI = "https://lore-api.example/api/auth/callback";
const OAUTH_ACCESS_TOKEN = "gho_rollback_oauth_token";

const activeServers: Server[] = [];

describe("Step 3 release keeps the OAuth App for rollback (FR-147, FR-148)", () => {
  afterEach(async () => {
    while (activeServers.length > 0) {
      const server = activeServers.pop();

      if (server) {
        await closeHttpServer(server);
      }
    }
  });

  it("keeps secrets.githubOAuth beside secrets.githubApp in deploy/install/values.yaml and wires GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET on lore-api beside the Step 3 App client", () => {
    const repoRoot = findRepoRoot(import.meta.url);
    const values = parseInstallValues(repoRoot);
    const secretsTemplate = readRepoFile(
      repoRoot,
      "deploy/install/templates/secrets.yaml",
    );
    const deploymentTemplate = readRepoFile(
      repoRoot,
      "deploy/chart/charts/lore-api-helm/templates/deployment.yaml",
    );

    expect({
      appClientKeys: sortedKeys(values.secrets.githubApp).filter((key) =>
        key.startsWith("client"),
      ),
      oauthClientKeys: sortedKeys(values.secrets.githubOAuth),
      apiChartOAuthSecret:
        values["lore-platform"]["lore-api"].githubOAuthSecret.name,
      installSecretWiresOAuth:
        secretsTemplate.includes("lore-github-oauth") &&
        secretsTemplate.includes("githubOAuth"),
      deploymentWiresBothClients: [
        "GITHUB_APP_CLIENT_ID",
        "GITHUB_APP_CLIENT_SECRET",
        "GITHUB_OAUTH_CLIENT_ID",
        "GITHUB_OAUTH_CLIENT_SECRET",
      ].every((name) =>
        new RegExp(`-\\s+name:\\s+${name}\\b`).test(deploymentTemplate),
      ),
    }).toEqual({
      appClientKeys: ["clientId", "clientSecret"],
      oauthClientKeys: ["clientId", "clientSecret"],
      apiChartOAuthSecret: "lore-github-oauth",
      installSecretWiresOAuth: true,
      deploymentWiresBothClients: true,
    });
  });

  it("keeps secrets.githubOAuth in deploy/install/values.yaml and requires GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET in runUpgradeCheck so an older release rolled back to finds them", async () => {
    const repoRoot = findRepoRoot(import.meta.url);
    const values = parseInstallValues(repoRoot);
    let githubCalls = 0;
    const countingFetch: typeof fetch = async () => {
      githubCalls += 1;

      return new Response("{}");
    };
    const withoutId = await runUpgradeCheck({
      env: omitKey(COMPLETE_STEP3_ENV, "GITHUB_OAUTH_CLIENT_ID"),
      fetch: countingFetch,
    });
    const withoutSecret = await runUpgradeCheck({
      env: omitKey(COMPLETE_STEP3_ENV, "GITHUB_OAUTH_CLIENT_SECRET"),
      fetch: countingFetch,
    });

    expect({
      oauthValueKeys: sortedKeys(values.secrets.githubOAuth),
      missingIdProblem: withoutId.problems.some((problem) =>
        problem.includes("GITHUB_OAUTH_CLIENT_ID"),
      ),
      missingSecretProblem: withoutSecret.problems.some((problem) =>
        problem.includes("GITHUB_OAUTH_CLIENT_SECRET"),
      ),
      githubCalls,
    }).toEqual({
      oauthValueKeys: ["clientId", "clientSecret"],
      missingIdProblem: true,
      missingSecretProblem: true,
      githubCalls: 0,
    });
  });

  it("signs a person in through the OAuth App after runRollbackCleanup ends Step 3 sessions and deletes stored GitHub tokens", async () => {
    const repoRoot = findRepoRoot(import.meta.url);
    const oauthConfig = readKeptOAuthConfig(repoRoot, COMPLETE_STEP3_ENV);
    const store = createPostUpgradeStore();
    const step3Minted = await seedStep3MintedToken(store.pool);
    const kubernetesApiUrl = await startKubeServer([["lore-api-1"], []]);

    await runRollbackCleanup({
      pool: store.pool,
      kubernetesApiUrl,
      kubernetesToken: KUBE_TOKEN,
      namespace: "lore-api",
      deploymentName: "lore-api",
      waitTimeoutMs: 2000,
      pollIntervalMs: 10,
    });

    const storedGithubTokensAfterRollback = store.storedGithubTokenCount();
    const outcome = await signInThroughKeptOAuthApp(
      oauthConfig,
      store,
      COMPLETE_STEP3_ENV.GITHUB_APP_CLIENT_ID,
    );

    expect({
      step3SessionRevoked: store.isRevoked("step3-session-1"),
      step3MintedRevoked: store.isRevoked(step3Minted.row.id),
      storedGithubTokensAfterRollback,
      olderReleaseSchemaCompatible: olderReleaseSchemaCompatible(repoRoot),
    }).toEqual({
      step3SessionRevoked: true,
      step3MintedRevoked: true,
      storedGithubTokensAfterRollback: 0,
      olderReleaseSchemaCompatible: true,
    });
    expect({
      consentEndpoint: outcome.consentEndpoint,
      consentClientId: outcome.consentClientId,
      exchangedClientIds: outcome.exchangedClientIds,
      appClientAcceptedByOAuthApp: outcome.appClientAcceptedByOAuthApp,
      session: outcome.session,
      replayedRedeem: outcome.replayedRedeem,
      storedGithubTokensAfterSignIn: store.storedGithubTokenCount(),
    }).toEqual({
      consentEndpoint: "https://github.com/login/oauth/authorize",
      consentClientId: "oauth-client-id",
      exchangedClientIds: ["oauth-client-id", "Iv1.app-client"],
      appClientAcceptedByOAuthApp: false,
      session: {
        kind: "user",
        login: "alice",
        name: "Alice",
        repos: ["acme/repo-one"],
        scopes: SESSION_SCOPES,
        revokedAt: null,
      },
      replayedRedeem: null,
      storedGithubTokensAfterSignIn: 0,
    });
  });

  it("documents in docs/install/README.md that lore-api is stopped while the Step 3 upgrade cleanup runs, as the rollback section already does", () => {
    const repoRoot = findRepoRoot(import.meta.url);
    const guide = readRepoFile(repoRoot, "docs/install/README.md");
    const rollbackSection = extractSection(guide, /^##\s+.*\broll\s*back\b/im);
    const upgradeSection = extractSection(guide, /^##\s+.*\bupgrade\b/im);

    expect({
      rollbackMentionsStop: mentionsLoreApiStopped(rollbackSection),
      upgradeSectionPresent: upgradeSection.length > 0,
      upgradeMentionsStop: mentionsLoreApiStopped(upgradeSection),
      upgradeMentionsCleanup: /\bcleanup\b/i.test(upgradeSection),
    }).toEqual({
      rollbackMentionsStop: true,
      upgradeSectionPresent: true,
      upgradeMentionsStop: true,
      upgradeMentionsCleanup: true,
    });
  });
});

interface InstallValues {
  secrets: {
    githubApp: Record<string, unknown>;
    githubOAuth: Record<string, unknown>;
  };
  "lore-platform": {
    "lore-api": {
      githubOAuthSecret: {
        name: string;
      };
    };
  };
}

interface KeptOAuthConfig {
  clientId: string;
  clientSecret: string;
  org: string;
  redirectUri: string;
}

interface StoredTokenRow {
  id: string;
  kind: "user" | "service";
  login: string | null;
  name: string;
  repos: string[];
  scopes: string[];
  releaseKind: string | null;
  revokedAt: Date | null;
}

interface StoredGithubPair {
  tokenId: string;
  encryptedTokens: string;
}

function parseInstallValues(repoRoot: string): InstallValues {
  return parse(
    readRepoFile(repoRoot, "deploy/install/values.yaml"),
  ) as InstallValues;
}

function sortedKeys(record: Record<string, unknown>): string[] {
  return Object.keys(record).sort();
}

function omitKey(
  env: Record<string, string>,
  omitted: string,
): Record<string, string | undefined> {
  return { ...env, [omitted]: undefined };
}

function readKeptOAuthConfig(
  repoRoot: string,
  env: Record<string, string>,
): KeptOAuthConfig {
  const values = parseInstallValues(repoRoot);
  const deployment = readRepoFile(
    repoRoot,
    "deploy/chart/charts/lore-api-helm/templates/deployment.yaml",
  );
  const secretName = values["lore-platform"]["lore-api"].githubOAuthSecret.name;

  enforceTrue(
    secretName === "lore-github-oauth" &&
      deployment.includes("GITHUB_OAUTH_CLIENT_ID") &&
      deployment.includes("GITHUB_OAUTH_CLIENT_SECRET"),
    Error,
    "lore-api deployment must wire GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET from lore-github-oauth",
  );

  return {
    clientId: env.GITHUB_OAUTH_CLIENT_ID,
    clientSecret: env.GITHUB_OAUTH_CLIENT_SECRET,
    org: env.GITHUB_ORG,
    redirectUri: CALLBACK_URI,
  };
}

function olderReleaseSchemaCompatible(repoRoot: string): boolean {
  const migrationsDir = path.join(
    repoRoot,
    "deploy/chart/charts/ui-helm/migrations",
  );
  const files = readdirSync(migrationsDir)
    .filter((file) => /^01(?:3[4-9]|4\d)_.*\.sql$/.test(file))
    .sort();

  enforceTrue(files.length > 0, Error, "expected Step 3 SQL migrations");

  return files.every((file) =>
    migrationKeepsOlderInsertsCompatible(
      readFileSync(path.join(migrationsDir, file), "utf8"),
    ),
  );
}

function migrationKeepsOlderInsertsCompatible(sql: string): boolean {
  const altersAuthTable =
    /ALTER\s+TABLE\s+(?:lore\.login_handoffs|pipeline\.api_tokens)\b/i.test(
      sql,
    );

  if (!altersAuthTable) {
    return true;
  }

  return !/ADD\s+COLUMN(?:\s+IF\s+NOT\s+EXISTS)?\s+\w+\s+\w+[^,;]*\bNOT\s+NULL\b(?![^,;]*\bDEFAULT\b)/i.test(
    sql,
  );
}

function seedStep3MintedToken(pool: Pool) {
  return mintApiToken(pool, {
    name: "step3-minted-pat",
    scopes: ["read"],
    createdBy: "bob",
    expiresAt: null,
    kind: "service",
    user: {
      login: "bob",
      displayName: "Bob",
      avatarUrl: "",
      repos: [],
      githubId: 99,
    },
  });
}

async function signInThroughKeptOAuthApp(
  oauthConfig: KeptOAuthConfig,
  store: ReturnType<typeof createPostUpgradeStore>,
  appClientId: string,
) {
  const handoffs = memoryLoginHandoffs({ now: () => FIXED_NOW_MS });
  const exchangedClientIds: string[] = [];
  const githubFetch = createOAuthGithubFetch(oauthConfig, exchangedClientIds);
  const login = await beginOAuthLogin(handoffs, oauthConfig);
  const callbackLocation = await finishOAuthCallback(
    handoffs,
    oauthConfig,
    githubFetch,
    login.state,
  );
  const redeemCode = new URL(callbackLocation).searchParams.get("code") ?? "";
  const session = await redeemOlderReleaseSession(handoffs, store, redeemCode);
  const replayedRedeem = await handoffs.take(redeemCode, "redeem");
  const appExchange = await exchangeCode(
    {
      clientId: appClientId,
      clientSecret: oauthConfig.clientSecret,
      code: "oauth-code-1",
      redirectUri: oauthConfig.redirectUri,
    },
    githubFetch,
  );

  return {
    consentEndpoint: `${login.consentUrl.origin}${login.consentUrl.pathname}`,
    consentClientId: login.consentUrl.searchParams.get("client_id"),
    exchangedClientIds,
    appClientAcceptedByOAuthApp: appExchange !== null,
    session,
    replayedRedeem,
  };
}

async function beginOAuthLogin(
  handoffs: LoginHandoffs,
  oauthConfig: KeptOAuthConfig,
) {
  const state = await handoffs.put("state", {
    returnUrl: RETURN_URL,
    grant: null,
  });
  const consentUrl = new URL(
    authorizeUrl({
      clientId: oauthConfig.clientId,
      redirectUri: oauthConfig.redirectUri,
      state,
    }),
  );

  return { state, consentUrl };
}

async function finishOAuthCallback(
  handoffs: LoginHandoffs,
  oauthConfig: KeptOAuthConfig,
  githubFetch: typeof fetch,
  state: string,
): Promise<string> {
  const started = await handoffs.take(state, "state");

  enforceTrue(started, Error, "expected pending OAuth state handoff");
  const exchanged = await exchangeCode(
    {
      clientId: oauthConfig.clientId,
      clientSecret: oauthConfig.clientSecret,
      code: "oauth-code-1",
      redirectUri: oauthConfig.redirectUri,
    },
    githubFetch,
  );

  enforceTrue(
    exchanged !== null &&
      exchanged.refreshToken === undefined &&
      exchanged.expiresIn === undefined,
    Error,
    "expected OAuth App access token without expiry or refresh token",
  );
  const grant = await buildOlderReleaseGrant(
    exchanged.accessToken,
    oauthConfig.org,
    githubFetch,
  );
  const redeemCode = await handoffs.put("redeem", {
    returnUrl: started.returnUrl,
    grant,
  });

  return redeemRedirect(started.returnUrl, redeemCode);
}

async function buildOlderReleaseGrant(
  accessToken: string,
  org: string,
  githubFetch: typeof fetch,
): Promise<UserGrant> {
  const [viewer, role, repoEntries] = await Promise.all([
    fetchViewer(accessToken, githubFetch),
    fetchOrgRole(accessToken, org, githubFetch),
    fetchUserRepos(accessToken, githubFetch),
  ]);

  enforceTrue(
    viewer !== null && role !== null,
    Error,
    "expected active org member",
  );
  const { avatar_url: avatarUrl, id: githubId, login, name } = viewer;
  const repos = Array.from(repoEntries, ({ full_name }) => full_name);

  return {
    avatarUrl,
    githubId,
    login,
    name: name ?? login,
    repos,
    scopes: SESSION_SCOPES,
  };
}

async function redeemOlderReleaseSession(
  handoffs: LoginHandoffs,
  store: ReturnType<typeof createPostUpgradeStore>,
  redeemCode: string,
) {
  const handoff = await handoffs.take(redeemCode, "redeem");

  enforceTrue(handoff?.grant, Error, "expected valid redeem handoff");

  return store.insertOlderReleaseSession(handoff.grant);
}

function createOAuthGithubFetch(
  oauthConfig: KeptOAuthConfig,
  exchangedClientIds: string[],
): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));

    if (url.pathname === "/login/oauth/access_token") {
      return answerOAuthTokenExchange(init, oauthConfig, exchangedClientIds);
    }

    return answerGithubRestRead(url.pathname, init, oauthConfig.org);
  };
}

function answerOAuthTokenExchange(
  init: RequestInit | undefined,
  oauthConfig: KeptOAuthConfig,
  exchangedClientIds: string[],
): Response {
  const body = parseJsonBody(init);

  exchangedClientIds.push(body.client_id ?? "");

  if (!matchesOAuthExchange(body, oauthConfig)) {
    return Response.json({ error: "bad_verification_code" }, { status: 401 });
  }

  return Response.json({
    access_token: OAUTH_ACCESS_TOKEN,
    token_type: "bearer",
    scope: "read:user,read:org,repo",
  });
}

function parseJsonBody(init: RequestInit | undefined): Record<string, string> {
  return JSON.parse(String(init?.body ?? "{}")) as Record<string, string>;
}

function matchesOAuthExchange(
  body: Record<string, string>,
  oauthConfig: KeptOAuthConfig,
): boolean {
  return (
    body.client_id === oauthConfig.clientId &&
    body.client_secret === oauthConfig.clientSecret &&
    body.code === "oauth-code-1"
  );
}

function answerGithubRestRead(
  pathname: string,
  init: RequestInit | undefined,
  org: string,
): Response {
  const headers = new Headers(init?.headers);

  if (headers.get("authorization") !== `Bearer ${OAUTH_ACCESS_TOKEN}`) {
    return Response.json(
      { message: "Requires authentication" },
      { status: 401 },
    );
  }

  if (pathname === "/user") {
    return Response.json({
      id: 77,
      login: "alice",
      name: "Alice",
      avatar_url: "https://avatars.example/alice",
    });
  }

  if (pathname === `/user/memberships/orgs/${org}`) {
    return Response.json({ state: "active", role: "member" });
  }

  if (pathname === "/user/repos") {
    return Response.json([
      { full_name: `${org}/repo-one`, owner: { login: org } },
    ]);
  }

  return Response.json({ message: "Not Found" }, { status: 404 });
}

function createPostUpgradeStore() {
  const rows: StoredTokenRow[] = [
    {
      id: "step3-session-1",
      kind: "user",
      login: "bob",
      name: "Bob",
      repos: ["acme/repo-one"],
      scopes: SESSION_SCOPES,
      releaseKind: "step3",
      revokedAt: null,
    },
  ];
  const githubPairs: StoredGithubPair[] = [
    { tokenId: "step3-session-1", encryptedTokens: "sealed-step3-pair" },
  ];
  const execute = (sql: string, params: unknown[] = []) =>
    Promise.resolve(applyStoreSql(rows, githubPairs, sql, params));
  const client = { query: execute, release: () => undefined };
  const pool = {
    query: execute,
    connect: async () => client,
  } as unknown as Pool;

  return {
    pool,
    storedGithubTokenCount: () => githubPairs.length,
    isRevoked: (id: string) =>
      rows.find((row) => row.id === id)?.revokedAt !== null,
    insertOlderReleaseSession: (grant: {
      login: string;
      name: string;
      repos: string[];
      scopes: string[];
    }) => insertOlderReleaseSessionRow(rows, grant),
  };
}

function insertOlderReleaseSessionRow(
  rows: StoredTokenRow[],
  grant: { login: string; name: string; repos: string[]; scopes: string[] },
) {
  const session: StoredTokenRow = {
    id: `older-session-${rows.length + 1}`,
    kind: "user",
    login: grant.login,
    name: grant.name,
    repos: grant.repos,
    scopes: grant.scopes,
    releaseKind: null,
    revokedAt: null,
  };

  rows.push(session);

  return {
    kind: session.kind,
    login: session.login,
    name: session.name,
    repos: session.repos,
    scopes: session.scopes,
    revokedAt: session.revokedAt,
  };
}

function applyStoreSql(
  rows: StoredTokenRow[],
  githubPairs: StoredGithubPair[],
  sql: string,
  params: unknown[],
) {
  if (sql.includes("INSERT INTO pipeline.api_tokens")) {
    return insertStep3TokenRow(rows, params);
  }

  if (sql.includes("UPDATE pipeline.api_tokens")) {
    return revokeMatchingRows(rows, sql);
  }

  if (sql.includes("DELETE FROM pipeline.user_session_tokens")) {
    githubPairs.splice(0, githubPairs.length);
  }

  return { rows: [], rowCount: 0 };
}

function insertStep3TokenRow(rows: StoredTokenRow[], params: unknown[]) {
  const name = String(params[0]);
  const hash = String(params[1]);
  const scopes = params[2] as string[];
  const id = `minted-${createHash("sha256").update(hash).digest("hex").slice(0, 8)}`;

  rows.push({
    id,
    kind: params[5] === "user" ? "user" : "service",
    login: typeof params[6] === "string" ? params[6] : null,
    name,
    repos: [],
    scopes,
    releaseKind: "step3",
    revokedAt: null,
  });

  return {
    rows: [{ id, name, scopes, created_at: FIXED_NOW_ISO }],
    rowCount: 1,
  };
}

function revokeMatchingRows(rows: StoredTokenRow[], sql: string) {
  if (sql.includes("kind = 'user'")) {
    revokeUserRows(rows);
  }

  if (sql.includes("release_kind IS NOT NULL")) {
    revokeStep3Rows(rows);
  }

  return { rows: [], rowCount: 0 };
}

function revokeUserRows(rows: StoredTokenRow[]): void {
  for (const row of rows) {
    if (row.revokedAt === null && row.kind === "user") {
      row.revokedAt = new Date(FIXED_NOW_ISO);
    }
  }
}

function revokeStep3Rows(rows: StoredTokenRow[]): void {
  for (const row of rows) {
    if (row.revokedAt === null && row.releaseKind !== null) {
      row.revokedAt = new Date(FIXED_NOW_ISO);
    }
  }
}

function startKubeServer(podSnapshots: string[][]): Promise<string> {
  const cursor = { index: 0 };
  const server = createServer((req, res) => {
    respondKube(req, res, podSnapshots, cursor);
  });

  activeServers.push(server);

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();

      enforceTrue(
        address !== null && typeof address !== "string",
        Error,
        "expected TCP port",
      );
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function respondKube(
  req: IncomingMessage,
  res: ServerResponse,
  podSnapshots: string[][],
  cursor: { index: number },
): void {
  if (req.headers.authorization !== `Bearer ${KUBE_TOKEN}`) {
    writeJsonResponse(res, 401, { status: "Failure" });

    return;
  }

  if (req.method === "PATCH") {
    writeJsonResponse(res, 200, { kind: "Scale", spec: { replicas: 0 } });

    return;
  }
  const names =
    podSnapshots[Math.min(cursor.index, podSnapshots.length - 1)] ?? [];

  cursor.index += 1;
  writeJsonResponse(res, 200, {
    kind: "PodList",
    items: names.map((name) => ({
      metadata: { name },
      status: { phase: "Running" },
    })),
  });
}

function writeJsonResponse(
  res: ServerResponse,
  status: number,
  body: unknown,
): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function closeHttpServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => {
      if (err) {
        reject(err);

        return;
      }
      resolve();
    });
  });
}

function extractSection(markdown: string, headingPattern: RegExp): string {
  const match = headingPattern.exec(markdown);

  if (!match) {
    return "";
  }
  const rest = markdown.slice(match.index);
  const nextHeading = /\n##\s+/.exec(rest.slice(match[0].length));

  return nextHeading
    ? rest.slice(0, match[0].length + nextHeading.index)
    : rest;
}

function mentionsLoreApiStopped(section: string): boolean {
  const mentionsApi = /lore-api/i.test(section);
  const mentionsStop = /\bstop(?:s|ped)?\b|\bscales?\b[\s\S]*\bto zero\b/i.test(
    section,
  );

  return mentionsApi && mentionsStop;
}

function readRepoFile(repoRoot: string, relativePath: string): string {
  const fullPath = path.join(repoRoot, relativePath);

  enforceTrue(
    existsSync(fullPath),
    Error,
    `step3-oauth-rollback: expected file is missing — ${fullPath}`,
  );

  return readFileSync(fullPath, "utf8");
}

function findRepoRoot(startUrl: string): string {
  let dir = path.dirname(fileURLToPath(startUrl));

  for (;;) {
    if (
      existsSync(path.join(dir, "infra")) &&
      existsSync(path.join(dir, ".github"))
    ) {
      return dir;
    }
    const parent = path.dirname(dir);

    enforceTrue(
      parent !== dir,
      Error,
      "repo root containing both infra/ and .github/ was not found above the test file",
    );
    dir = parent;
  }
}
