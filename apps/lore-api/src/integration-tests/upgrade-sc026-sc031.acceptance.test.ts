import {
  createHash,
  createVerify,
  generateKeyPairSync,
  randomBytes,
} from "node:crypto";
import { execFile } from "node:child_process";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Server } from "@hapi/hapi";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { buildServer } from "../app/build-server.js";
import { runUpgradeCheck } from "../work/auth/upgrade-check.js";
import { runUpgradeCleanup } from "../work/auth/upgrade-cleanup.js";
import { mintApiToken } from "../work/tokens/mint-token.js";
import { restoreEnv } from "./restore-env.js";

const API_URL = "http://localhost:3001";
const UI_URL = "http://localhost:3000";
const GITHUB_ORG = "acme";
const INSTALLATION_ID = "42";
const ADMIN_TOKEN = "sc026-sc031-admin-token";
const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const APP_KEYS = generateKeyPairSync("rsa", { modulusLength: 2048 });
const APP_PRIVATE_PEM = APP_KEYS.privateKey.export({
  type: "pkcs1",
  format: "pem",
}) as string;
const APP_PUBLIC_PEM = APP_KEYS.publicKey.export({
  type: "pkcs1",
  format: "pem",
}) as string;

const NEW_MODE_OMITTED_KEYS = [
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "LORE_USER_TOKEN_ENCRYPTION_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
  "GITHUB_OAUTH_CLIENT_ID",
  "GITHUB_OAUTH_CLIENT_SECRET",
  "GITHUB_ORG",
] as const;

interface KubeTrace {
  actions: string[];
  podSnapshots: Array<Array<{ metadata: { name: string } }>>;
  onFirstRunningPodPoll?: () => Promise<void>;
}

describe("Upgrade safety and pre-upgrade validation (SC-026, SC-031)", () => {
  restoreEnv();

  let pool: pg.Pool;
  let server: Server;
  let savedFetch: typeof globalThis.fetch;
  const createdTokenIds: string[] = [];
  const createdGithubIds: number[] = [];
  let nextGithubId = 991200;

  beforeAll(async () => {
    savedFetch = globalThis.fetch;
    configureIntegrationEnv();
    pool = createTestPool();
    setPool(pool);
    server = buildServer(() => pool, 0);
    await server.start();
  }, 30_000);

  beforeEach(() => {
    installDefaultGithubFetch();
  });

  afterAll(async () => {
    globalThis.fetch = savedFetch;
    setPool(null as never);

    if (server) {
      await server.stop();
    }

    await cleanupDatabase(pool, createdTokenIds, createdGithubIds);
  }, 30_000);

  it("leaves no active session from an outgoing-release sign-in during upgrade because lore-api is scaled to zero pods before cleanup revokes pre-upgrade rows", async () => {
    const step3UserGithubId = nextGithubId + 1;

    nextGithubId = step3UserGithubId;
    createdGithubIds.push(step3UserGithubId);

    const seeded = await seedSc026Tokens(
      pool,
      createdTokenIds,
      step3UserGithubId,
    );
    const cleanupRun = await runCleanupWhileOutgoingSignsIn(
      pool,
      createdTokenIds,
    );
    const outgoingMe = await callWithBearer(
      server,
      "/api/auth/me",
      cleanupRun.outgoingSessionToken,
    );
    const outgoingRedeem = await server.inject({
      method: "POST",
      url: "/api/auth/redeem",
      payload: { code: cleanupRun.outgoingHandoffCode },
    });
    const step3Me = await callWithBearer(
      server,
      "/api/auth/me",
      seeded.step3User.token,
    );
    const revocations = await readRevokedFlags(pool, [
      cleanupRun.outgoingSessionId,
      seeded.preUpgradeService.id,
      seeded.step3User.id,
      seeded.ciToken.id,
    ]);

    expect({
      kubeActions: cleanupRun.kubeActions,
      outgoingMeStatus: outgoingMe.statusCode,
      outgoingRedeemStatus: outgoingRedeem.statusCode,
      step3MeStatus: step3Me.statusCode,
      outgoingRevoked: revocations.get(cleanupRun.outgoingSessionId),
      serviceRevoked: revocations.get(seeded.preUpgradeService.id),
      step3UserRevoked: revocations.get(seeded.step3User.id),
      ciRevoked: revocations.get(seeded.ciToken.id),
    }).toEqual({
      kubeActions: [
        "PATCH /apis/apps/v1/namespaces/lore-api/deployments/lore-api/scale replicas=0",
        "GET /api/v1/namespaces/lore-api/pods app=lore-api -> 1",
        "GET /api/v1/namespaces/lore-api/pods app=lore-api -> 0",
      ],
      outgoingMeStatus: 401,
      outgoingRedeemStatus: 401,
      step3MeStatus: 200,
      outgoingRevoked: true,
      serviceRevoked: true,
      step3UserRevoked: false,
      ciRevoked: false,
    });
  });

  it("fails the pre-upgrade check when the App lacks Members (read) or any required new-mode setting or Secret key is omitted", async () => {
    const baseEnv = buildFullUpgradeEnv();
    const lackingMembers = await runUpgradeCheck({
      env: baseEnv,
      fetch: buildGithubAppFetch({ membersLevel: "none", orgProbeStatus: 200 }),
    });
    const probeRefused = await runUpgradeCheck({
      env: baseEnv,
      fetch: buildGithubAppFetch({ membersLevel: "read", orgProbeStatus: 403 }),
    });
    const omittedOutcomes = await Promise.all(
      NEW_MODE_OMITTED_KEYS.map(async (key) => {
        const check = await runUpgradeCheck({
          env: omitEnvKey(baseEnv, key),
          fetch: buildGithubAppFetch({
            membersLevel: "read",
            orgProbeStatus: 200,
          }),
        });

        return {
          key,
          hasProblem: check.problems.some((line) => line.includes(key)),
        };
      }),
    );
    const cliResult = await runUpgradeCheckCli(
      omitEnvKey(baseEnv, "LORE_USER_TOKEN_ENCRYPTION_KEY", "GITHUB_APP_ID"),
    );

    expect({
      lackingMembersProblems: lackingMembers.problems,
      probeRefusedFailed: probeRefused.problems.length > 0,
      omittedOutcomes,
      cliExitCode: cliResult.exitCode,
      cliNamesEncryptionKey: cliResult.output.includes(
        "LORE_USER_TOKEN_ENCRYPTION_KEY",
      ),
    }).toEqual({
      lackingMembersProblems: [
        "installation lacks the Members (read) permission",
      ],
      probeRefusedFailed: true,
      omittedOutcomes: NEW_MODE_OMITTED_KEYS.map((key) => ({
        key,
        hasProblem: true,
      })),
      cliExitCode: 1,
      cliNamesEncryptionKey: true,
    });
  });

  it("keeps lore-api serving with every session and minted token intact in PostgreSQL when the pre-upgrade check fails", async () => {
    const activeUserGithubId = nextGithubId + 1;

    nextGithubId = activeUserGithubId;
    createdGithubIds.push(activeUserGithubId);

    const seeded = await seedSc031Tokens(
      pool,
      createdTokenIds,
      activeUserGithubId,
    );
    const kube = await startMockKubeServer({ actions: [], podSnapshots: [] });
    const checkOutcome = await runUpgradeCheckThenMaybeCleanup(pool, kube.url);

    await kube.close();

    const activeMe = await callWithBearer(
      server,
      "/api/auth/me",
      seeded.activeUser.token,
    );
    const serviceRepos = await callWithBearer(
      server,
      "/api/repos",
      seeded.preUpgradeService.token,
    );
    const revocations = await readRevokedFlags(pool, [
      seeded.outgoingUser.id,
      seeded.preUpgradeService.id,
      seeded.activeUser.id,
    ]);

    expect({
      checkFailed: checkOutcome.problems.length > 0,
      checkNamesWebhookSecret: checkOutcome.problems.some((line) =>
        line.includes("GITHUB_APP_WEBHOOK_SECRET"),
      ),
      kubeActions: kube.actions,
      activeMeStatus: activeMe.statusCode,
      serviceReposStatus: serviceRepos.statusCode,
      outgoingUserRevoked: revocations.get(seeded.outgoingUser.id),
      serviceTokenRevoked: revocations.get(seeded.preUpgradeService.id),
      activeUserRevoked: revocations.get(seeded.activeUser.id),
    }).toEqual({
      checkFailed: true,
      checkNamesWebhookSecret: true,
      kubeActions: [],
      activeMeStatus: 200,
      serviceReposStatus: 200,
      outgoingUserRevoked: false,
      serviceTokenRevoked: false,
      activeUserRevoked: false,
    });
  });
});

async function seedSc026Tokens(
  pool: pg.Pool,
  createdTokenIds: string[],
  step3UserGithubId: number,
) {
  const step3User = await seedToken(pool, createdTokenIds, {
    name: "sc026-step3-user",
    kind: "user",
    scopes: ["read", "write"],
    githubId: step3UserGithubId,
    login: `sc026-step3-${step3UserGithubId}`,
  });

  await markSessionFresh(pool, step3User.id);

  const preUpgradeService = await seedToken(pool, createdTokenIds, {
    name: "sc026-pre-upgrade-service",
    kind: "service",
    scopes: ["read"],
  });
  const ciToken = await seedToken(pool, createdTokenIds, {
    name: "sc026-ci-token",
    kind: "ci",
    scopes: ["write"],
    githubRepoId: "99026",
  });

  return { step3User, preUpgradeService, ciToken };
}

async function runCleanupWhileOutgoingSignsIn(
  pool: pg.Pool,
  createdTokenIds: string[],
) {
  let outgoingSessionToken = "";
  let outgoingSessionId = "";
  let outgoingHandoffCode = "";

  await forgetCleanupDone(pool);
  const kube = await startMockKubeServer({
    actions: [],
    podSnapshots: [[{ metadata: { name: "lore-api-outgoing-pod" } }], []],
    onFirstRunningPodPoll: async () => {
      const outgoingSession = await seedToken(pool, createdTokenIds, {
        name: "sc026-outgoing-signin",
        kind: "user",
        scopes: ["read", "write"],
        login: "sc026-outgoing-person",
      });

      outgoingSessionToken = outgoingSession.token;
      outgoingSessionId = outgoingSession.id;
      outgoingHandoffCode = await seedOutgoingStep2Handoff(
        pool,
        "sc026-outgoing-person",
      );
    },
  });

  try {
    await runUpgradeCleanup({
      pool,
      kubernetesApiUrl: kube.url,
      kubernetesToken: "kube-cleanup-token",
      namespace: "lore-api",
      deploymentName: "lore-api",
      waitTimeoutMs: 2_000,
      pollIntervalMs: 5,
    });
  } finally {
    await kube.close();
  }

  return {
    kubeActions: kube.actions,
    outgoingSessionToken,
    outgoingSessionId,
    outgoingHandoffCode,
  };
}

async function seedSc031Tokens(
  pool: pg.Pool,
  createdTokenIds: string[],
  activeUserGithubId: number,
) {
  const outgoingUser = await seedToken(pool, createdTokenIds, {
    name: "sc031-outgoing-user",
    kind: "user",
    scopes: ["read", "write"],
    login: "sc031-outgoing-person",
  });
  const preUpgradeService = await seedToken(pool, createdTokenIds, {
    name: "sc031-service-token",
    kind: "service",
    scopes: ["read"],
  });
  const activeUser = await seedToken(pool, createdTokenIds, {
    name: "sc031-active-user",
    kind: "user",
    scopes: ["read", "write"],
    githubId: activeUserGithubId,
    login: `sc031-active-${activeUserGithubId}`,
  });

  await markSessionFresh(pool, activeUser.id);

  return { outgoingUser, preUpgradeService, activeUser };
}

async function runUpgradeCheckThenMaybeCleanup(
  pool: pg.Pool,
  kubernetesApiUrl: string,
) {
  const checkOutcome = await runUpgradeCheck({
    env: omitEnvKey(buildFullUpgradeEnv(), "GITHUB_APP_WEBHOOK_SECRET"),
    fetch: buildGithubAppFetch({
      membersLevel: "none",
      orgProbeStatus: 200,
    }),
  });

  if (checkOutcome.problems.length === 0) {
    await runUpgradeCleanup({
      pool,
      kubernetesApiUrl,
      kubernetesToken: "kube-cleanup-token",
      namespace: "lore-api",
      deploymentName: "lore-api",
      waitTimeoutMs: 2_000,
      pollIntervalMs: 5,
    });
  }

  return checkOutcome;
}

function configureIntegrationEnv(): void {
  process.env.LORE_API_URL = API_URL;
  process.env.LORE_UI_URL = UI_URL;
  process.env.GITHUB_ORG = GITHUB_ORG;
  process.env.GITHUB_APP_CLIENT_ID = "sc026-sc031-client-id";
  process.env.GITHUB_APP_CLIENT_SECRET = "sc026-sc031-client-secret";
  process.env.GITHUB_APP_INSTALLATION_ID = INSTALLATION_ID;
  process.env.GITHUB_TOKEN = "sc026-sc031-app-token";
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
  tokenIds: string[],
  githubIds: number[],
): Promise<void> {
  if (!pool) {
    return;
  }

  if (tokenIds.length > 0) {
    await pool.query("DELETE FROM pipeline.api_tokens WHERE id = ANY($1)", [
      tokenIds,
    ]);
  }

  if (githubIds.length > 0) {
    await pool.query(
      "DELETE FROM pipeline.person_generations WHERE github_id = ANY($1)",
      [githubIds],
    );
  }
  await forgetCleanupDone(pool);
  await pool.query("DELETE FROM lore.login_handoffs WHERE return_url = $1", [
    `${UI_URL}/sc026-upgrade`,
  ]);
  await pool.end();
}

async function seedToken(
  pool: pg.Pool,
  createdTokenIds: string[],
  input: {
    name: string;
    kind: "user" | "service" | "ci";
    scopes: string[];
    githubId?: number;
    login?: string;
    githubRepoId?: string;
  },
): Promise<{ id: string; token: string }> {
  const minted = await mintApiToken(pool, {
    name: input.name,
    scopes: input.scopes,
    createdBy: "sc026-sc031-test",
    expiresAt: null,
    kind: input.kind,
    githubRepoId: input.githubRepoId,
    user: input.login
      ? {
          login: input.login,
          displayName: input.login,
          avatarUrl: "",
          repos: [],
          githubId: input.githubId,
        }
      : undefined,
  });

  createdTokenIds.push(minted.row.id);

  return { id: minted.row.id, token: minted.token };
}

async function markSessionFresh(pool: pg.Pool, tokenId: string): Promise<void> {
  await pool.query(
    `UPDATE pipeline.api_tokens
       SET membership_checked_at = now(), repos_refreshed_at = now()
       WHERE id = $1`,
    [tokenId],
  );
}

async function seedOutgoingStep2Handoff(
  pool: pg.Pool,
  login: string,
): Promise<string> {
  const code = `sc026-step2-code-${randomBytes(8).toString("hex")}`;
  const codeHash = createHash("sha256").update(code).digest("hex");

  await pool.query(
    `INSERT INTO lore.login_handoffs
       (code_hash, phase, return_url, grant_json, expires_at)
     VALUES ($1, 'redeem', $2, $3, now() + interval '10 minutes')`,
    [
      codeHash,
      `${UI_URL}/sc026-upgrade`,
      JSON.stringify({
        login,
        name: login,
        avatarUrl: "",
        scopes: ["read", "write"],
        repos: [],
      }),
    ],
  );

  return code;
}

async function readRevokedFlags(
  pool: pg.Pool,
  tokenIds: string[],
): Promise<Map<string, boolean>> {
  const { rows } = await pool.query<{ id: string; isRevoked: boolean }>(
    `SELECT id, (revoked_at IS NOT NULL) AS "isRevoked"
       FROM pipeline.api_tokens
       WHERE id = ANY($1)`,
    [tokenIds],
  );

  return new Map(rows.map((row) => [row.id, row.isRevoked]));
}

function callWithBearer(server: Server, url: string, token: string) {
  return server.inject({
    method: "GET",
    url,
    headers: { authorization: `Bearer ${token}` },
  });
}

async function startMockKubeServer(trace: KubeTrace): Promise<{
  url: string;
  actions: string[];
  close: () => Promise<void>;
}> {
  const server = createServer((req, res) => {
    void routeKubeRequest(req, res, trace);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const addr = server.address();

  enforceTrue(
    addr !== null && typeof addr === "object",
    Error,
    "mock kubernetes server failed to bind a port",
  );

  return {
    url: `http://127.0.0.1:${addr.port}`,
    actions: trace.actions,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);

            return;
          }
          resolve();
        });
      }),
  };
}

async function routeKubeRequest(
  req: IncomingMessage,
  res: ServerResponse,
  trace: KubeTrace,
): Promise<void> {
  if (req.headers.authorization !== "Bearer kube-cleanup-token") {
    writeJsonResponse(res, 401, { message: "Unauthorized" });

    return;
  }

  const parsed = new URL(req.url ?? "/", "http://127.0.0.1");

  if (isScalePatch(req.method, parsed.pathname)) {
    await handleScalePatch(req, res, parsed.pathname, trace);

    return;
  }

  if (isPodListRequest(req.method, parsed.pathname)) {
    await handlePodList(res, parsed, trace);

    return;
  }

  writeJsonResponse(res, 404, { message: "Not Found" });
}

function isScalePatch(method: string | undefined, pathname: string): boolean {
  return (
    method === "PATCH" &&
    pathname === "/apis/apps/v1/namespaces/lore-api/deployments/lore-api/scale"
  );
}

function isPodListRequest(
  method: string | undefined,
  pathname: string,
): boolean {
  return method === "GET" && pathname === "/api/v1/namespaces/lore-api/pods";
}

async function handleScalePatch(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  trace: KubeTrace,
): Promise<void> {
  const body = JSON.parse(await readBody(req)) as {
    spec?: { replicas?: number };
  };

  trace.actions.push(
    `PATCH ${pathname} replicas=${String(body.spec?.replicas)}`,
  );
  writeJsonResponse(res, 200, {
    spec: { replicas: body.spec?.replicas ?? 0 },
  });
}

async function handlePodList(
  res: ServerResponse,
  parsed: URL,
  trace: KubeTrace,
): Promise<void> {
  const label = parsed.searchParams.get("labelSelector") ?? "";
  const podEntries = trace.podSnapshots.shift() ?? [];

  trace.actions.push(`GET ${parsed.pathname} ${label} -> ${podEntries.length}`);
  await runFirstPodPollCallback(podEntries.length, trace);
  writeJsonResponse(res, 200, { items: podEntries });
}

async function runFirstPodPollCallback(
  podCount: number,
  trace: KubeTrace,
): Promise<void> {
  if (podCount === 0 || !trace.onFirstRunningPodPoll) {
    return;
  }
  const callback = trace.onFirstRunningPodPoll;

  trace.onFirstRunningPodPoll = undefined;
  await callback();
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];

    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function writeJsonResponse(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  res.writeHead(statusCode, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function buildFullUpgradeEnv(): Record<string, string> {
  return {
    GITHUB_APP_ID: "4242",
    GITHUB_APP_PRIVATE_KEY: APP_PRIVATE_PEM,
    GITHUB_APP_INSTALLATION_ID: INSTALLATION_ID,
    GITHUB_APP_CLIENT_ID: "Iv1.appclient",
    GITHUB_APP_CLIENT_SECRET: "app-client-secret",
    LORE_USER_TOKEN_ENCRYPTION_KEY: ENCRYPTION_KEY,
    GITHUB_APP_WEBHOOK_SECRET: "app-webhook-secret",
    GITHUB_OAUTH_CLIENT_ID: "oauth-client-id",
    GITHUB_OAUTH_CLIENT_SECRET: "oauth-client-secret",
    GITHUB_ORG,
  };
}

function omitEnvKey(
  env: Record<string, string>,
  ...omitted: string[]
): Record<string, string | undefined> {
  const next: Record<string, string | undefined> = { ...env };

  for (const key of omitted) {
    delete next[key];
  }

  return next;
}

function buildGithubAppFetch(options: {
  membersLevel: "read" | "none";
  orgProbeStatus: number;
}): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const pathname = requestPathname(input);
    const auth = new Headers(init?.headers).get("authorization") ?? "";

    return routeGithubAppMock(pathname, auth, options);
  }) as typeof fetch;
}

function requestPathname(input: string | URL | Request): string {
  const raw =
    typeof input === "string" || input instanceof URL
      ? String(input)
      : input.url;

  return new URL(raw).pathname;
}

function routeGithubAppMock(
  pathname: string,
  auth: string,
  options: { membersLevel: "read" | "none"; orgProbeStatus: number },
): Response {
  return (
    installationMockResponse(pathname, auth, options.membersLevel) ??
    accessTokenMockResponse(pathname, auth) ??
    membersProbeMockResponse(pathname, auth, options.orgProbeStatus) ??
    Response.json({ message: "Not Found" }, { status: 404 })
  );
}

function installationMockResponse(
  pathname: string,
  auth: string,
  membersLevel: "read" | "none",
): Response | null {
  if (pathname !== `/app/installations/${INSTALLATION_ID}`) {
    return null;
  }

  if (!verifyAppJwt(auth, "4242")) {
    return null;
  }

  return Response.json({
    account: { login: GITHUB_ORG },
    permissions:
      membersLevel === "read"
        ? { members: "read", contents: "read" }
        : { contents: "read" },
  });
}

function accessTokenMockResponse(
  pathname: string,
  auth: string,
): Response | null {
  if (pathname !== `/app/installations/${INSTALLATION_ID}/access_tokens`) {
    return null;
  }

  if (!verifyAppJwt(auth, "4242")) {
    return null;
  }

  return Response.json({ token: "ghs_upgrade_probe_token" }, { status: 201 });
}

function membersProbeMockResponse(
  pathname: string,
  auth: string,
  orgProbeStatus: number,
): Response | null {
  if (pathname !== `/orgs/${GITHUB_ORG}/members`) {
    return null;
  }

  if (auth !== "Bearer ghs_upgrade_probe_token") {
    return null;
  }

  return Response.json(
    orgProbeStatus === 200 ? [{ login: "alice" }] : { message: "Forbidden" },
    { status: orgProbeStatus },
  );
}

function verifyAppJwt(authHeader: string, expectedIssuer: string): boolean {
  const token = authHeader.replace(/^Bearer\s+/i, "");
  const parts = token.split(".");

  if (parts.length !== 3) {
    return false;
  }

  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  const verifier = createVerify("RSA-SHA256");

  verifier.update(`${encodedHeader}.${encodedPayload}`);

  if (!verifier.verify(APP_PUBLIC_PEM, encodedSignature, "base64url")) {
    return false;
  }

  const payload = JSON.parse(
    Buffer.from(encodedPayload, "base64url").toString("utf8"),
  ) as { iss?: unknown };

  return String(payload.iss) === expectedIssuer;
}

function installDefaultGithubFetch(): void {
  globalThis.fetch = (async (input: string | URL | Request) => {
    return Response.json(
      { message: `unexpected fetch: ${String(input)}` },
      { status: 404 },
    );
  }) as typeof fetch;
}

function runUpgradeCheckCli(
  env: Record<string, string | undefined>,
): Promise<{ exitCode: number; output: string }> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(here, "../../../..");
  const tsxBin = path.join(repoRoot, "node_modules/.bin/tsx");
  const cliPath = path.join(
    repoRoot,
    "apps/lore-api/src/work/auth/upgrade-check-cli.ts",
  );

  return new Promise((resolve) => {
    execFile(
      tsxBin,
      [cliPath],
      {
        cwd: repoRoot,
        env: { PATH: process.env.PATH, ...env },
        timeout: 15_000,
      },
      (error, stdout, stderr) => {
        resolve({
          exitCode: exitCodeOf(error),
          output: `${stdout}\n${stderr}`,
        });
      },
    );
  });
}

function exitCodeOf(error: unknown): number {
  if (!error) {
    return 0;
  }
  const failed = error as { code?: number | string };

  return typeof failed.code === "number" ? failed.code : 1;
}

async function forgetCleanupDone(pool: pg.Pool): Promise<void> {
  await pool.query("DELETE FROM lore.schema_migrations WHERE version = $1", [
    "step3/upgrade-cleanup",
  ]);
}
