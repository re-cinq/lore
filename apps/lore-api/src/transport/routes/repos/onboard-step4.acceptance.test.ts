import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { upgradedStations } from "../../../work/repo/stations-ready.fixtures.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Server } from "@hapi/hapi";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { useMirrorOwner } from "@re-cinq/lore-shared/floor/floor-client.js";
import { enrolRepo } from "@re-cinq/lore-shared/onboard/enrol-repo.js";
import { buildServer } from "../../../app/build-server.js";
import { openSecret, sealSecret } from "../../../outbound/secret-cipher.js";

const API_URL = "https://lore-api.example.com";
const UI_URL = "https://lore-ui.example.com";
const WEBHOOK_URL = "https://lore-events.example.com/api/events";
const FLOOR_URL = "https://floor.example.com";
const SHARED_ADMIN_TOKEN = "shared-admin-ingest-token-value";
const SHARED_WEBHOOK_SECRET = "shared-webhook-signing-secret";
const STATION_SERVICE_TOKEN = "lore_station_service_admin_token";
const APP_TOKEN = "ghs_test_installation_token";
const USER_ACCESS_TOKEN = "ghu_ada_onboard_access";
const USER_REFRESH_TOKEN = "ghr_ada_onboard_refresh";
const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const REPO_SECRET_PUBLIC_KEY = randomBytes(32).toString("base64");
const BASE_NOW_MS = new Date("2026-11-22T06:00:00.000Z").getTime();
const FIXED_ISO = "2026-11-22T06:00:00.000Z";
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

let nowMs = BASE_NOW_MS;

interface RepoRecord {
  id: string;
  owner: string;
  name: string;
  full_name: string;
  github_id: string;
  owner_id: string;
  default_branch: string;
  ci_auth_mode: string | null;
  webhook_secret: string | null;
  webhook_moved: boolean;
  workflow_moved: boolean;
  token_moved: boolean;
  onboarded_at: string;
  onboarding_pr_url: string | null;
  onboarding_pr_merged: boolean;
  settings: Record<string, unknown>;
}

interface GithubWrite {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

interface PoolState {
  repos: RepoRecord[];
  apiTokens: Array<Record<string, unknown>>;
  sessionTokens: Array<Record<string, unknown>>;
  handoffs: Map<string, Record<string, unknown>>;
}

interface Harness {
  server: Server;
  state: PoolState;
  githubWrites: GithubWrite[];
  hooks: Array<{
    id: number;
    config: Record<string, unknown>;
    events: string[];
  }>;
}

describe("Step 4 onboarding workflows, webhook secret and CI token (FR-274, FR-275, FR-276, FR-277, FR-306, FR-307)", () => {
  beforeEach(() => {
    nowMs += 600_000;
    vi.useFakeTimers({ now: nowMs, toFake: ["Date"] });
    configureEnv();
    useMirrorOwner(async () => null);
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
    setPool(null as never);
  });

  it("on an identity install, creates the webhook with a per-repository secret, writes no LORE_INGEST_TOKEN secret, and records the repository moved for its webhook and workflow", async () => {
    process.env.LORE_CI_IDENTITY_TOKENS = "true";
    const harness = createHarness();
    const sessionToken = await signInPerson(harness.server);

    const onboardRes = await postOnboard(harness.server, sessionToken, {
      repo: "acme/new-repo",
    });
    const repoRow = storedRepo(harness.state.repos, "acme/new-repo");
    const ownPlaintext = webhookPlaintextOf(repoRow);
    const pingRes = await deliverWebhookPing(
      harness.server,
      "acme/new-repo",
      301,
      ownPlaintext,
    );
    const secretPuts = secretWritePaths(harness.githubWrites, "acme/new-repo");
    const createdHook = harness.hooks[0];

    expect({
      onboardStatus: onboardRes.statusCode,
      pingStatus: pingRes.statusCode,
      secretPuts,
      webhookUsesOwnSecret: hookUsesOwnSecret(createdHook, ownPlaintext),
      pingRequested: hasGithubWrite(
        harness.githubWrites,
        "POST",
        "/repos/acme/new-repo/hooks/77/pings",
      ),
      ciAuthMode: repoRow.ci_auth_mode,
      webhookMoved: repoRow.webhook_moved,
      workflowMoved: repoRow.workflow_moved,
    }).toEqual({
      onboardStatus: 200,
      pingStatus: 202,
      secretPuts: [],
      webhookUsesOwnSecret: true,
      pingRequested: true,
      ciAuthMode: "identity",
      webhookMoved: true,
      workflowMoved: true,
    });
  });

  it("on a token install, sets LORE_INGEST_TOKEN to the repository's own stored CI token rather than the shared admin token and records webhook and token moved", async () => {
    process.env.LORE_CI_IDENTITY_TOKENS = "false";
    const harness = createHarness();
    const sessionToken = await signInPerson(harness.server);

    const onboarded = await onboardAndObserve(harness, sessionToken, {
      fullName: "acme/token-repo",
      githubRepoId: "302",
    });
    const repoRow = storedRepo(harness.state.repos, "acme/token-repo");
    const ownPlaintext = webhookPlaintextOf(repoRow);
    const pingRes = await deliverWebhookPing(
      harness.server,
      "acme/token-repo",
      302,
      ownPlaintext,
    );
    const enrolOutcome = await enrolUnlessTokenMoved(
      harness,
      "acme/token-repo",
      repoRow,
    );
    const ingestCheck = await checkStoredCiToken(
      harness.server,
      "acme/token-repo",
      enrolOutcome.writtenSecret,
    );

    expect({
      onboardStatus: onboarded.status,
      pingStatus: pingRes.statusCode,
      onboardAvoidedSharedSecret:
        onboarded.secretPuts.length === 0 || onboarded.mintedCiTokens > 0,
      enrolCiAuth: enrolOutcome.ciAuth,
      writtenSecretNotSharedAdmin:
        enrolOutcome.writtenSecret !== null &&
        enrolOutcome.writtenSecret !== SHARED_ADMIN_TOKEN,
      ingestWithOwnTokenStatus: ingestCheck.ingestStatus,
      orgRouteWithOwnTokenStatus: ingestCheck.orgStatus,
      webhookUsesOwnSecret: isOwnWebhookSecret(ownPlaintext),
      ...movedRecordOf(storedRepo(harness.state.repos, "acme/token-repo")),
      activeCiTokenCount: activeCiTokensFor(harness.state, "302").length,
    }).toEqual({
      onboardStatus: 200,
      pingStatus: 202,
      onboardAvoidedSharedSecret: true,
      enrolCiAuth: "token",
      writtenSecretNotSharedAdmin: true,
      ingestWithOwnTokenStatus: 200,
      orgRouteWithOwnTokenStatus: 403,
      webhookUsesOwnSecret: true,
      ciAuthMode: "token",
      webhookMoved: true,
      tokenMoved: true,
      workflowMoved: false,
      activeCiTokenCount: 1,
    });
  });

  it("re-onboarding a repository leaves its moved records intact and replaces neither its webhook secret nor its stored CI token", async () => {
    process.env.LORE_CI_IDENTITY_TOKENS = "false";
    const existingWebhookPlaintext = "existing-repo-own-webhook-secret";
    const existingCiToken = "lore_ci_existing_repo_token_303";
    const harness = createHarness([
      {
        id: "repo-moved-token",
        owner: "acme",
        name: "moved-token",
        full_name: "acme/moved-token",
        github_id: "303",
        owner_id: "42",
        default_branch: "main",
        ci_auth_mode: "token",
        webhook_secret: sealSecret(existingWebhookPlaintext, ENCRYPTION_KEY),
        webhook_moved: true,
        workflow_moved: false,
        token_moved: true,
        onboarded_at: FIXED_ISO,
        onboarding_pr_url: null,
        onboarding_pr_merged: true,
        settings: {},
      },
    ]);

    seedCiToken(harness.state, "303", existingCiToken);
    const sessionToken = await signInPerson(harness.server);

    const reonboardRes = await postOnboard(harness.server, sessionToken, {
      repo: "acme/moved-token",
      reonboard: true,
    });
    const repoRow = storedRepo(harness.state.repos, "acme/moved-token");
    const secretPuts = secretWritePaths(
      harness.githubWrites,
      "acme/moved-token",
    );
    const ingestCheck = await harness.server.inject({
      method: "GET",
      url: "/api/repos/acme/moved-token/ingest-state?kind=test-report",
      headers: { authorization: `Bearer ${existingCiToken}` },
    });

    expect({
      reonboardStatus: reonboardRes.statusCode,
      secretPuts,
      webhookSecretPreserved: webhookSecretIs(
        findRepo(harness.state.repos, "acme/moved-token"),
        existingWebhookPlaintext,
      ),
      webhookMoved: repoRow.webhook_moved,
      tokenMoved: repoRow.token_moved,
      ciAuthMode: repoRow.ci_auth_mode,
      activeCiTokens: activeCiTokensFor(harness.state, "303").length,
      existingCiTokenStillWorks: ingestCheck.statusCode === 200,
    }).toEqual({
      reonboardStatus: 200,
      secretPuts: [],
      webhookSecretPreserved: true,
      webhookMoved: true,
      tokenMoved: true,
      ciAuthMode: "token",
      activeCiTokens: 1,
      existingCiTokenStillWorks: true,
    });
  });
});

function configureEnv(): void {
  delete process.env.LORE_DGRAPH_HTTP;
  delete process.env.GITHUB_HOST;
  delete process.env.LORE_CI_IDENTITY_TOKENS;
  process.env.LORE_API_URL = API_URL;
  process.env.LORE_INGEST_URL = API_URL;
  process.env.LORE_UI_URL = UI_URL;
  process.env.LORE_WEBHOOK_URL = WEBHOOK_URL;
  process.env.LORE_WEBHOOK_SECRET = SHARED_WEBHOOK_SECRET;
  process.env.LORE_INGEST_TOKEN = SHARED_ADMIN_TOKEN;
  process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  process.env.FLOOR_API_URL = FLOOR_URL;
  process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
  process.env.GITHUB_APP_CLIENT_ID = "Iv1.testclient";
  process.env.GITHUB_APP_CLIENT_SECRET = "app-client-secret";
  process.env.GITHUB_APP_INSTALLATION_ID = "42";
  process.env.GITHUB_ORG = "acme";
  process.env.GITHUB_TOKEN = APP_TOKEN;
}

function createHarness(initialRepos: RepoRecord[] = []): Harness {
  const state: PoolState = {
    repos: initialRepos.map((repo) => ({ ...repo })),
    apiTokens: [
      {
        id: "tok-station-service",
        token_hash: sha256Hex(STATION_SERVICE_TOKEN),
        name: "stations-service",
        kind: "service",
        scopes: ["admin"],
        github_id: null,
        github_repo_id: null,
        login: "stations",
        display_name: "Stations",
        avatar_url: null,
        repos: [],
        created_at: new Date(BASE_NOW_MS),
        repos_refreshed_at: new Date(BASE_NOW_MS),
        expires_at: null,
        revoked_at: null,
        generation: 1,
      },
    ],
    sessionTokens: [],
    handoffs: new Map(),
  };
  const githubWrites: GithubWrite[] = [];
  const hooks: Array<{
    id: number;
    config: Record<string, unknown>;
    events: string[];
  }> = [];
  const pool = createFakePool(state);

  setPool(pool as never);
  installFetchStub({ githubWrites, hooks });

  return {
    server: buildServer(() => pool as never),
    state,
    githubWrites,
    hooks,
  };
}

function seedCiToken(
  state: PoolState,
  githubRepoId: string,
  plaintext: string,
): void {
  state.apiTokens.push({
    id: `tok-ci-${githubRepoId}`,
    token_hash: sha256Hex(plaintext),
    name: `ci:${githubRepoId}`,
    kind: "ci",
    scopes: [],
    github_id: null,
    github_repo_id: githubRepoId,
    login: null,
    display_name: null,
    avatar_url: null,
    repos: [],
    created_at: new Date(BASE_NOW_MS),
    repos_refreshed_at: new Date(BASE_NOW_MS),
    expires_at: null,
    revoked_at: null,
    generation: 1,
  });
}

interface EnrolOutcome {
  ciAuth: string | null;
  writtenSecret: string | null;
}

async function onboardAndObserve(
  harness: Harness,
  sessionToken: string,
  target: { fullName: string; githubRepoId: string },
): Promise<{ status: number; secretPuts: string[]; mintedCiTokens: number }> {
  const onboardRes = await postOnboard(harness.server, sessionToken, {
    repo: target.fullName,
  });

  return {
    status: onboardRes.statusCode,
    secretPuts: secretWritePaths(harness.githubWrites, target.fullName),
    mintedCiTokens: activeCiTokensFor(harness.state, target.githubRepoId)
      .length,
  };
}

async function enrolUnlessTokenMoved(
  harness: Harness,
  fullName: string,
  repoRow: RepoRecord,
): Promise<EnrolOutcome> {
  if (repoRow.token_moved) {
    return { ciAuth: "token", writtenSecret: null };
  }

  return enrolRepoForTokenInstall(harness, fullName);
}

async function enrolRepoForTokenInstall(
  harness: Harness,
  fullName: string,
): Promise<EnrolOutcome> {
  const variables = new Map<string, string>();
  const secrets = new Map<string, string>();

  await enrolRepo(
    {
      repo: {
        read: () => Promise.resolve(null),
        defaultBranch: () => Promise.resolve("main"),
        commitFile: () => Promise.resolve(),
      },
      settings: {
        setRepoVariable: (name, value) => {
          variables.set(name, value);

          return Promise.resolve();
        },
        setRepoSecret: (name, value) => {
          secrets.set(name, value);

          return Promise.resolve();
        },
      },
      ciKey: async () => {
        const res = await harness.server.inject({
          method: "POST",
          url: `/api/repos/${fullName}/ci-token`,
          headers: { authorization: `Bearer ${STATION_SERVICE_TOKEN}` },
        });
        const body = JSON.parse(res.payload) as {
          token: string;
          ci_auth: "identity" | "token";
        };

        return { token: body.token, ciAuth: body.ci_auth };
      },
      issues: { createLabels: () => Promise.resolve() },
      audit: () => Promise.resolve(),
    },
    { repo: fullName, branch: "lore/onboard/task-1", taskId: "task-1" },
  );

  return {
    ciAuth: variables.get("LORE_CI_AUTH") ?? null,
    writtenSecret: secrets.get("LORE_INGEST_TOKEN") ?? null,
  };
}

async function checkStoredCiToken(
  server: Server,
  fullName: string,
  token: string | null,
): Promise<{ ingestStatus: number; orgStatus: number }> {
  if (!token) {
    return { ingestStatus: 0, orgStatus: 0 };
  }
  const ingestRes = await server.inject({
    method: "GET",
    url: `/api/repos/${fullName}/ingest-state?kind=test-report`,
    headers: { authorization: `Bearer ${token}` },
  });
  const orgRes = await server.inject({
    method: "GET",
    url: "/api/repos",
    headers: { authorization: `Bearer ${token}` },
  });

  return {
    ingestStatus: ingestRes.statusCode,
    orgStatus: orgRes.statusCode,
  };
}

async function postOnboard(
  server: Server,
  token: string,
  payload: Record<string, unknown>,
) {
  const queued = await server.inject({
    method: "POST",
    url: "/api/onboard",
    headers: { authorization: `Bearer ${token}` },
    payload,
  });

  if (queued.statusCode === 200 && !("webhook" in (queued.result as object))) {
    await server.inject({
      method: "POST",
      url: `/api/repos/${String(payload.repo)}/onboarding/webhook`,
      headers: { authorization: `Bearer ${STATION_SERVICE_TOKEN}` },
    });
  }

  return queued;
}

async function deliverWebhookPing(
  server: Server,
  fullName: string,
  githubId: number,
  secret: string,
) {
  const payload = JSON.stringify({
    zen: "Keep it logically awesome.",
    hook_id: 77,
    repository: {
      id: githubId,
      full_name: fullName,
      default_branch: "main",
    },
  });
  const signature =
    "sha256=" + createHmac("sha256", secret).update(payload).digest("hex");

  return server.inject({
    method: "POST",
    url: "/api/webhook/github",
    headers: {
      "content-type": "application/json",
      "x-github-event": "ping",
      "x-github-delivery": randomUUID(),
      "x-hub-signature-256": signature,
    },
    payload,
  });
}

async function signInPerson(server: Server): Promise<string> {
  const start = await server.inject({
    method: "GET",
    url: `/api/auth/login?return=${encodeURIComponent(`${UI_URL}/repos`)}`,
  });
  const state = new URL(String(start.headers.location)).searchParams.get(
    "state",
  );
  const callback = await server.inject({
    method: "GET",
    url: `/api/auth/callback?code=oauth-code&state=${encodeURIComponent(state ?? "")}`,
  });
  const code = new URL(String(callback.headers.location)).searchParams.get(
    "code",
  );
  const redeemed = await server.inject({
    method: "POST",
    url: "/api/auth/redeem",
    payload: { code },
  });

  return (redeemed.result as { token: string }).token;
}

const ABSENT_REPO: RepoRecord = {
  id: "",
  owner: "",
  name: "",
  full_name: "",
  github_id: "",
  owner_id: "",
  default_branch: "",
  ci_auth_mode: null,
  webhook_secret: null,
  webhook_moved: false,
  workflow_moved: false,
  token_moved: false,
  onboarded_at: "",
  onboarding_pr_url: null,
  onboarding_pr_merged: false,
  settings: {},
};

function storedRepo(repos: RepoRecord[], fullName: string): RepoRecord {
  return findRepo(repos, fullName) ?? ABSENT_REPO;
}

function movedRecordOf(repoRow: RepoRecord) {
  return {
    ciAuthMode: repoRow.ci_auth_mode,
    webhookMoved: repoRow.webhook_moved,
    tokenMoved: repoRow.token_moved,
    workflowMoved: repoRow.workflow_moved,
  };
}

function webhookPlaintextOf(repoRow: RepoRecord): string {
  return repoRow.webhook_secret
    ? openSecret(repoRow.webhook_secret, ENCRYPTION_KEY, "webhook secret")
    : "";
}

function webhookSecretIs(
  repoRow: RepoRecord | undefined,
  expectedPlaintext: string,
): boolean {
  return (
    repoRow?.webhook_secret !== null &&
    openSecret(
      repoRow?.webhook_secret ?? "",
      ENCRYPTION_KEY,
      "webhook secret",
    ) === expectedPlaintext
  );
}

function hookUsesOwnSecret(
  hook: Harness["hooks"][number] | undefined,
  ownPlaintext: string,
): boolean {
  return (
    isOwnWebhookSecret(ownPlaintext) && hook?.config.secret === ownPlaintext
  );
}

function isOwnWebhookSecret(plaintext: string): boolean {
  return Boolean(plaintext) && plaintext !== SHARED_WEBHOOK_SECRET;
}

function findRepo(
  repos: RepoRecord[],
  fullName: string,
): RepoRecord | undefined {
  return repos.find(
    (repo) => repo.full_name.toLowerCase() === fullName.toLowerCase(),
  );
}

function activeCiTokensFor(state: PoolState, githubRepoId: string) {
  return state.apiTokens.filter(
    (entry) =>
      entry.kind === "ci" &&
      entry.github_repo_id === githubRepoId &&
      entry.revoked_at === null,
  );
}

function secretWritePaths(writes: GithubWrite[], fullName: string): string[] {
  return writes
    .filter(
      (write) =>
        write.method === "PUT" &&
        write.path.startsWith(`/repos/${fullName}/actions/secrets/`),
    )
    .map((write) => write.path);
}

function hasGithubWrite(
  writes: GithubWrite[],
  method: string,
  path: string,
): boolean {
  return writes.some((write) => write.method === method && write.path === path);
}

function createFakePool(state: PoolState) {
  const pool = makePool();
  const tx = { active: false, staged: cloneState(state) };

  pool.query.mockImplementation(async (sql: string, params: unknown[] = []) =>
    executeSql(state, sql, params),
  );
  pool.__client.query.mockImplementation(
    async (sql: string, params: unknown[] = []) =>
      runTxQuery(tx, state, sql, params),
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
    tx.staged = cloneState(committed);

    return { rows: [] };
  }

  if (trimmed === "COMMIT") {
    tx.active = false;
    replacePoolState(committed, tx.staged);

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
    repos: source.repos.map((row) => ({ ...row })),
    apiTokens: source.apiTokens.map((row) => ({ ...row })),
    sessionTokens: source.sessionTokens.map((row) => ({ ...row })),
    handoffs: new Map(
      [...source.handoffs.entries()].map(([key, row]) => [key, { ...row }]),
    ),
  };
}

function replacePoolState(target: PoolState, source: PoolState): void {
  target.repos.splice(0, target.repos.length, ...source.repos);
  target.apiTokens.splice(0, target.apiTokens.length, ...source.apiTokens);
  target.sessionTokens.splice(
    0,
    target.sessionTokens.length,
    ...source.sessionTokens,
  );
  target.handoffs.clear();

  for (const [key, row] of source.handoffs.entries()) {
    target.handoffs.set(key, row);
  }
}

function executeSql(
  state: PoolState,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  if (sql.includes("lore.login_handoffs")) {
    return handleHandoffSql(state.handoffs, sql, params);
  }

  if (isSessionTokensSql(sql)) {
    return handleSessionTokensSql(state, sql, params);
  }

  if (sql.includes("pipeline.api_tokens")) {
    return handleApiTokensSql(state, sql, params);
  }

  if (sql.includes("pipeline.tasks")) {
    return handleTasksSql(sql);
  }

  if (sql.includes("lore.repos")) {
    return handleReposSql(state.repos, sql, params);
  }

  return handleSystemSql(sql);
}

function isSessionTokensSql(sql: string): boolean {
  return (
    sql.includes("pipeline.user_session_tokens") &&
    !sql.trimStart().startsWith("UPDATE pipeline.api_tokens")
  );
}

function handleSystemSql(sql: string) {
  if (
    sql.trim() === "SELECT 1" ||
    sql.includes("information_schema.schemata")
  ) {
    return { rows: [{ ok: 1 }] };
  }

  if (sql.includes("FROM information_schema.tables")) {
    return { rows: [{ table_schema: "org_shared" }] };
  }

  return { rows: [] };
}

function handleHandoffSql(
  handoffs: Map<string, Record<string, unknown>>,
  sql: string,
  params: unknown[],
) {
  if (sql.includes("INSERT INTO lore.login_handoffs")) {
    const columns = insertColumnsOf(sql, "lore.login_handoffs");
    const row = mapColumns(columns, params);

    handoffs.set(String(row.code_hash), row);

    return { rows: [] };
  }

  if (!sql.includes("RETURNING")) {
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

function handleSessionTokensSql(
  state: PoolState,
  sql: string,
  params: unknown[],
) {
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

function handleApiTokensSql(state: PoolState, sql: string, params: unknown[]) {
  if (sql.includes("INSERT INTO pipeline.api_tokens")) {
    return insertApiToken(state, sql, params);
  }

  if (sql.includes("UPDATE pipeline.api_tokens")) {
    return updateApiTokens(state, sql, params);
  }
  const row = state.apiTokens.find((entry) => entry.token_hash === params[0]);

  return { rows: row ? [projectTokenRow(state, row)] : [] };
}

function insertApiToken(state: PoolState, sql: string, params: unknown[]) {
  const columns = insertColumnsOf(sql, "pipeline.api_tokens");
  const row = mapColumns(columns, params);
  const now = new Date(BASE_NOW_MS);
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

function updateApiTokens(state: PoolState, sql: string, params: unknown[]) {
  if (sql.includes("WHERE github_repo_id = $1")) {
    revokeCiTokensFor(state, String(params[0]));

    return { rows: [] };
  }
  const row = sql.includes("WHERE id = $1")
    ? state.apiTokens.find((entry) => entry.id === params[0])
    : state.apiTokens.find((entry) => entry.token_hash === params[0]);

  if (!row || row.revoked_at !== null) {
    return { rows: [] };
  }
  applyTokenFieldUpdates(row, sql, params);

  return {
    rows: sql.includes("RETURNING") ? [projectTokenRow(state, row)] : [],
  };
}

function revokeCiTokensFor(state: PoolState, githubRepoId: string): void {
  const now = new Date(BASE_NOW_MS);

  for (const entry of state.apiTokens) {
    if (
      entry.github_repo_id === githubRepoId &&
      entry.kind === "ci" &&
      entry.revoked_at === null
    ) {
      entry.revoked_at = now;
    }
  }
}

function applyTokenFieldUpdates(
  row: Record<string, unknown>,
  sql: string,
  params: unknown[],
): void {
  const now = new Date(BASE_NOW_MS);

  if (sql.includes("last_used = now()")) {
    row.last_used = now;
  }
  const reposMatch = /repos\s*=\s*\$(\d+)/i.exec(sql);

  if (reposMatch) {
    row.repos = params[Number(reposMatch[1]) - 1];
  }

  if (sql.includes("repos_refreshed_at = now()")) {
    row.repos_refreshed_at = now;
  }
}

function projectTokenRow(
  state: PoolState,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const refreshedAt = row.repos_refreshed_at ?? row.created_at;
  const githubRepoId = row.github_repo_id ?? null;
  const encryptedTokens = encryptedSessionTokensOf(state, row.id);

  return {
    id: row.id,
    scopes: row.scopes,
    kind: row.kind,
    github_id: row.github_id,
    github_repo_id: githubRepoId,
    githubRepoId,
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

function encryptedSessionTokensOf(state: PoolState, tokenId: unknown): unknown {
  const sessionRow = state.sessionTokens.find(
    (entry) => entry.token_id === tokenId,
  );

  return sessionRow?.encrypted_tokens ?? null;
}

function handleTasksSql(sql: string) {
  if (sql.includes("INSERT INTO pipeline.tasks")) {
    return {
      rows: [
        {
          id: "task-1",
          task_type: "onboard",
          status: "pending",
          priority: "normal",
          created_at: FIXED_ISO,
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
  repos: RepoRecord[],
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  if (sql.includes("INSERT INTO lore.repos")) {
    return insertOrUpsertRepo(repos, sql, params);
  }

  if (/^\s*UPDATE\s+lore\.repos\b/i.test(sql)) {
    return updateRepoRows(repos, sql, params);
  }

  return selectRepoRows(repos, sql, params);
}

function insertOrUpsertRepo(
  repos: RepoRecord[],
  sql: string,
  params: unknown[],
) {
  const columns = insertColumnsOf(sql, "lore.repos");
  const inserted = mapColumns(columns, params);
  const fullName = String(inserted.full_name ?? params[2]);
  const existing = findRepo(repos, fullName);

  if (existing) {
    applyUpsertSet(existing, sql, params, inserted);

    return { rows: [{ id: existing.id }] };
  }

  const created = newRepoRecord(fullName, inserted, params);

  repos.push(created);

  return { rows: [{ id: created.id }] };
}

function newRepoRecord(
  fullName: string,
  inserted: Record<string, unknown>,
  params: unknown[],
): RepoRecord {
  return {
    id: randomUUID(),
    owner: String(firstPresent(inserted.owner, params[0])),
    name: String(firstPresent(inserted.name, params[1])),
    full_name: fullName,
    github_id: String(firstPresent(inserted.github_id, params[3], "")),
    owner_id: String(firstPresent(inserted.owner_id, params[4], "")),
    default_branch: String(
      firstPresent(inserted.default_branch, params[5], "main"),
    ),
    ci_auth_mode: asNullableString(inserted.ci_auth_mode),
    webhook_secret: asNullableString(inserted.webhook_secret),
    webhook_moved: Boolean(inserted.webhook_moved),
    workflow_moved: Boolean(inserted.workflow_moved),
    token_moved: Boolean(inserted.token_moved),
    onboarded_at: FIXED_ISO,
    onboarding_pr_url: null,
    onboarding_pr_merged: false,
    settings: {},
  };
}

function firstPresent(...candidates: unknown[]): unknown {
  return candidates.reduce((chosen, next) => chosen ?? next);
}

function applyUpsertSet(
  existing: RepoRecord,
  sql: string,
  params: unknown[],
  inserted: Record<string, unknown>,
): void {
  const doUpdate = sql.split(/DO\s+UPDATE\s+SET/i)[1] ?? "";

  if (!doUpdate) {
    return;
  }
  applyRepoFieldUpdates(existing, doUpdate, params, inserted);
}

function updateRepoRows(repos: RepoRecord[], sql: string, params: unknown[]) {
  const matches = matchRepoTargets(repos, params);

  for (const repo of matches) {
    applyRepoFieldUpdates(repo, sql, params, {});
  }

  return { rows: matches.map(projectRepo) };
}

function applyRepoFieldUpdates(
  repo: RepoRecord,
  sql: string,
  params: unknown[],
  inserted: Record<string, unknown>,
): void {
  const update: RepoUpdate = { sql, params, inserted };

  applySecretUpdate(repo, sql, params);
  applyStringColumnUpdate(repo, "ci_auth_mode", update);
  applyBooleanColumnUpdate(repo, "webhook_moved", update);
  applyBooleanColumnUpdate(repo, "workflow_moved", update);
  applyBooleanColumnUpdate(repo, "token_moved", update);
}

interface RepoUpdate {
  sql: string;
  params: unknown[];
  inserted: Record<string, unknown>;
}

function applySecretUpdate(
  repo: RepoRecord,
  sql: string,
  params: unknown[],
): void {
  const coalesceSecret =
    /webhook_secret\s*=\s*COALESCE\s*\(\s*(?:lore\.repos\.)?webhook_secret\s*,\s*\$(\d+)\s*\)/i.exec(
      sql,
    );

  if (coalesceSecret) {
    repo.webhook_secret =
      repo.webhook_secret ?? String(params[Number(coalesceSecret[1]) - 1]);

    return;
  }
  const directSecret = /webhook_secret\s*=\s*\$(\d+)/i.exec(sql);

  if (directSecret) {
    const secretParam = params[Number(directSecret[1]) - 1];

    repo.webhook_secret = secretParam === null ? null : String(secretParam);
  }
}

function applyStringColumnUpdate(
  repo: RepoRecord,
  col: "ci_auth_mode",
  update: RepoUpdate,
): void {
  const { sql, params, inserted } = update;
  const coalesce = new RegExp(
    `${col}\\s*=\\s*COALESCE\\s*\\(\\s*(?:lore\\.repos\\.)?${col}\\s*,\\s*(?:EXCLUDED\\.${col}|\\$(\\d+))\\s*\\)`,
    "i",
  ).exec(sql);

  if (coalesce) {
    repo[col] = repo[col] ?? coalesceFallbackOf(coalesce, col, update);

    return;
  }
  const direct = new RegExp(
    `\\b${col}\\s*=\\s*(?:EXCLUDED\\.${col}|\\$(\\d+)|'([^']+)')`,
    "i",
  ).exec(sql);

  if (!direct) {
    return;
  }

  if (direct[1]) {
    repo[col] = asNullableString(params[Number(direct[1]) - 1]);

    return;
  }
  repo[col] = direct[2] ?? asNullableString(inserted[col]);
}

function coalesceFallbackOf(
  coalesce: RegExpExecArray,
  col: "ci_auth_mode",
  update: RepoUpdate,
): string | null {
  return coalesce[1]
    ? asNullableString(update.params[Number(coalesce[1]) - 1])
    : asNullableString(update.inserted[col]);
}

function applyBooleanColumnUpdate(
  repo: RepoRecord,
  col: "webhook_moved" | "workflow_moved" | "token_moved",
  update: RepoUpdate,
): void {
  const { sql, params, inserted } = update;
  const orExcluded = new RegExp(
    `${col}\\s*=\\s*(?:lore\\.repos\\.)?${col}\\s+OR\\s+EXCLUDED\\.${col}`,
    "i",
  ).exec(sql);

  if (orExcluded) {
    repo[col] = repo[col] || Boolean(inserted[col]);

    return;
  }
  const direct = new RegExp(
    `\\b${col}\\s*=\\s*(?:(true|false)|\\$(\\d+)|EXCLUDED\\.${col})`,
    "i",
  ).exec(sql);

  if (!direct) {
    return;
  }

  if (direct[1]) {
    repo[col] = direct[1].toLowerCase() === "true";

    return;
  }

  if (direct[2]) {
    repo[col] = Boolean(params[Number(direct[2]) - 1]);

    return;
  }
  repo[col] = Boolean(inserted[col]);
}

function selectRepoRows(repos: RepoRecord[], sql: string, params: unknown[]) {
  if (sql.includes("public_mirror")) {
    return selectMirrorOwner(repos, params);
  }

  if (sql.includes("id_count")) {
    const targets = matchRepoTargets(repos, params);

    return {
      rows: targets.map((repo) => ({
        github_id: repo.github_id,
        id_count: repos.filter((other) => other.github_id === repo.github_id)
          .length,
      })),
    };
  }

  if (sql.includes("AS onboarded")) {
    const targets = matchRepoTargets(repos, params);

    return { rows: targets.map(() => ({ onboarded: 1 })) };
  }

  if (sql.includes("<>")) {
    const conflict = repos.filter(
      (repo) =>
        repo.github_id === String(params[0]) &&
        repo.full_name.toLowerCase() !== String(params[1]).toLowerCase(),
    );

    return { rows: conflict.map(projectRepo) };
  }

  return { rows: matchRepoTargets(repos, params).map(projectRepo) };
}

function selectMirrorOwner(repos: RepoRecord[], params: unknown[]) {
  const mirror = String(params[0] ?? "").toLowerCase();
  const owner = repos.find(
    (repo) =>
      String(repo.settings.public_mirror ?? "").toLowerCase() === mirror,
  );

  return { rows: owner ? [{ full_name: owner.full_name }] : [] };
}

function matchRepoTargets(
  repos: RepoRecord[],
  params: unknown[],
): RepoRecord[] {
  const keys = params
    .filter((param) => param !== null && param !== undefined)
    .map((param) => String(param).toLowerCase());

  if (keys.length === 0) {
    return repos;
  }

  return repos.filter((repo) =>
    [repo.full_name, repo.github_id, repo.id].some((field) =>
      keys.includes(field.toLowerCase()),
    ),
  );
}

function projectRepo(repo: RepoRecord): Record<string, unknown> {
  return {
    ...repo,
    fullName: repo.full_name,
    githubId: repo.github_id,
    ownerId: repo.owner_id,
    defaultBranch: repo.default_branch,
  };
}

function installFetchStub(options: {
  githubWrites: GithubWrite[];
  hooks: Array<{
    id: number;
    config: Record<string, unknown>;
    events: string[];
  }>;
}): void {
  globalThis.fetch = async (input, init) => {
    const req = await readFetchRequest(input, init);
    const url = new URL(req.url);

    if (
      url.hostname === "github.com" &&
      url.pathname === "/login/oauth/access_token"
    ) {
      return jsonReply({
        access_token: USER_ACCESS_TOKEN,
        token_type: "bearer",
        expires_in: 28_800,
        refresh_token: USER_REFRESH_TOKEN,
        refresh_token_expires_in: 15_811_200,
      });
    }

    if (url.hostname === "floor.example.com") {
      return handleFloorFetch(url.pathname);
    }

    if (url.hostname === "api.github.com") {
      return handleGithubFetch(url, req, options);
    }

    return new Response("not found", { status: 404 });
  };
}

function handleFloorFetch(pathname: string): Response {
  if (pathname === "/blobs") {
    return jsonReply({ hash: `sha256-${"a".repeat(64)}` }, 201);
  }

  if (pathname === "/assembly-lines/onboard/start") {
    return jsonReply({ run: { id: "run-1" } }, 201);
  }

  return new Response("not found", { status: 404 });
}

function handleGithubFetch(
  url: URL,
  req: { method: string; bodyText: string },
  options: {
    githubWrites: GithubWrite[];
    hooks: Array<{
      id: number;
      config: Record<string, unknown>;
      events: string[];
    }>;
  },
): Response {
  const identityReply = handleGithubIdentityFetch(url);

  if (identityReply) {
    return identityReply;
  }

  return (
    handleGithubRepoMetaFetch(url, req) ??
    handleGithubActionsAndHooksFetch(url, req, options) ??
    new Response("not found", { status: 404 })
  );
}

function handleGithubIdentityFetch(url: URL): Response | null {
  return handleGithubPersonFetch(url) ?? handleGithubInstallationFetch(url);
}

function handleGithubPersonFetch(url: URL): Response | null {
  if (url.pathname === "/user") {
    return jsonReply({
      id: 42,
      login: "ada",
      name: "Ada Lovelace",
      avatar_url: "https://avatars.example.test/ada.png",
    });
  }

  if (url.pathname === "/user/memberships/orgs/acme") {
    return jsonReply({ state: "active", role: "admin" });
  }

  if (url.pathname === "/orgs/acme/memberships/ada") {
    return jsonReply({ state: "active", role: "admin" });
  }

  return null;
}

function handleGithubInstallationFetch(url: URL): Response | null {
  if (url.pathname === "/user/installations") {
    return jsonReply({
      installations: [{ id: 42, account: { login: "acme" } }],
    });
  }

  if (url.pathname === "/user/installations/42/repositories") {
    return jsonReply({
      total_count: 3,
      repositories: [
        githubRepoPayload("acme/new-repo", 301),
        githubRepoPayload("acme/token-repo", 302),
        githubRepoPayload("acme/moved-token", 303),
      ],
    });
  }

  if (url.pathname === "/app/installations/42/access_tokens") {
    return jsonReply({ token: APP_TOKEN }, 201);
  }

  return null;
}

function githubRepoPayload(fullName: string, id: number) {
  const [owner, name] = fullName.split("/");

  return {
    id,
    name,
    full_name: fullName,
    default_branch: "main",
    owner: { id: 42, login: owner },
    permissions: { admin: true, push: true, pull: true },
  };
}

function handleGithubRepoMetaFetch(
  url: URL,
  req: { method: string },
): Response | null {
  const pathname = decodeURIComponent(url.pathname);
  const repoMatch = /^\/repos\/(acme\/[^/]+)$/.exec(pathname);

  if (repoMatch && req.method === "GET") {
    return githubRepoMetaReply(repoMatch[1]);
  }

  if (/^\/repos\/acme\/[^/]+\/collaborators\/ada\/permission$/.test(pathname)) {
    return jsonReply({ permission: "admin" });
  }

  return handleGithubGitRefFetch(pathname, req.method);
}

function githubRepoMetaReply(fullName: string): Response {
  const idMap: Record<string, string> = {
    "acme/new-repo": "301",
    "acme/token-repo": "302",
    "acme/moved-token": "303",
  };

  return jsonReply({
    id: Number(idMap[fullName] ?? "399"),
    owner: { id: 42, login: "acme" },
    name: fullName.split("/")[1],
    full_name: fullName,
    default_branch: "main",
  });
}

function handleGithubGitRefFetch(
  pathname: string,
  method: string,
): Response | null {
  if (/^\/repos\/acme\/[^/]+\/git\/ref\/heads\/main$/.test(pathname)) {
    return jsonReply({ object: { sha: "main-sha-1" } });
  }

  if (/^\/repos\/acme\/[^/]+\/git\/refs$/.test(pathname) && method === "POST") {
    return jsonReply({ ref: "refs/heads/lore/onboard/task-1" }, 201);
  }

  return null;
}

function handleGithubActionsAndHooksFetch(
  url: URL,
  req: { method: string; bodyText: string },
  options: {
    githubWrites: GithubWrite[];
    hooks: Array<{
      id: number;
      config: Record<string, unknown>;
      events: string[];
    }>;
  },
): Response | null {
  if (url.pathname.endsWith("/actions/secrets/public-key")) {
    return jsonReply({ key_id: "key-1", key: REPO_SECRET_PUBLIC_KEY });
  }

  if (
    url.pathname.includes("/actions/secrets/") ||
    url.pathname.includes("/actions/variables")
  ) {
    options.githubWrites.push({
      method: req.method,
      path: url.pathname,
      body: parseJsonBody(req.bodyText),
    });

    return new Response(null, { status: 204 });
  }

  return handleGithubHooksFetch(url, req, options);
}

function handleGithubHooksFetch(
  url: URL,
  req: { method: string; bodyText: string },
  options: {
    githubWrites: GithubWrite[];
    hooks: Array<{
      id: number;
      config: Record<string, unknown>;
      events: string[];
    }>;
  },
): Response | null {
  if (/^\/repos\/acme\/[^/]+\/hooks$/.test(url.pathname)) {
    return handleGithubHooksListFetch(url, req, options);
  }

  return handleGithubSingleHookFetch(url, req, options);
}

function handleGithubHooksListFetch(
  url: URL,
  req: { method: string; bodyText: string },
  options: Pick<Harness, "githubWrites" | "hooks">,
): Response | null {
  if (req.method === "GET") {
    return jsonReply(options.hooks);
  }

  if (req.method !== "POST") {
    return null;
  }
  const body = parseJsonBody(req.bodyText);
  const created = {
    id: 77,
    config: (body.config as Record<string, unknown>) ?? {},
    events: (body.events as string[]) ?? [],
  };

  options.hooks.push(created);
  options.githubWrites.push({ method: "POST", path: url.pathname, body });

  return jsonReply(created, 201);
}

function handleGithubSingleHookFetch(
  url: URL,
  req: { method: string; bodyText: string },
  options: Pick<Harness, "githubWrites" | "hooks">,
): Response | null {
  if (
    /^\/repos\/acme\/[^/]+\/hooks\/\d+$/.test(url.pathname) &&
    req.method === "PATCH"
  ) {
    const body = parseJsonBody(req.bodyText);

    options.githubWrites.push({ method: "PATCH", path: url.pathname, body });

    return jsonReply({ id: 77, config: body.config, events: body.events });
  }

  if (
    /^\/repos\/acme\/[^/]+\/hooks\/\d+\/pings$/.test(url.pathname) &&
    req.method === "POST"
  ) {
    options.githubWrites.push({ method: "POST", path: url.pathname, body: {} });

    return new Response(null, { status: 204 });
  }

  return null;
}

async function readFetchRequest(
  input: string | URL | Request,
  init: RequestInit | undefined,
): Promise<{ url: string; method: string; bodyText: string }> {
  if (input instanceof Request) {
    return readRequestObject(input, init);
  }

  return {
    url: input.toString(),
    method: (init?.method ?? "GET").toUpperCase(),
    bodyText: typeof init?.body === "string" ? init.body : "",
  };
}

async function readRequestObject(
  input: Request,
  init: RequestInit | undefined,
): Promise<{ url: string; method: string; bodyText: string }> {
  return {
    url: input.url,
    method: (init?.method ?? input.method).toUpperCase(),
    bodyText: await input.clone().text(),
  };
}

function parseJsonBody(text: string): Record<string, unknown> {
  if (!text) {
    return {};
  }

  return JSON.parse(text) as Record<string, unknown>;
}

function insertColumnsOf(sql: string, table: string): string[] {
  const escaped = table.replace(".", "\\.");
  const match = new RegExp(`INSERT INTO ${escaped}\\s*\\(([^)]+)\\)`, "i").exec(
    sql,
  );

  return match ? match[1].split(",").map((column) => column.trim()) : [];
}

function mapColumns(
  columns: string[],
  params: unknown[],
): Record<string, unknown> {
  const record: Record<string, unknown> = {};

  columns.forEach((col, index) => {
    const valuePlaceholder = params[index];

    record[col] = valuePlaceholder;
  });

  return record;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function jsonReply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
