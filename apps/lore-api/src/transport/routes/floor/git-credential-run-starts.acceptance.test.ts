import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import {
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { loreAppLogin } from "@re-cinq/lore-shared/project/github-installations/lore-app-login.js";
import { buildServer } from "../../../app/build-server.js";

vi.mock(
  "@re-cinq/lore-shared/project/github-installations/lore-app-login.js",
  () => ({ loreAppLogin: vi.fn() }),
);

const INSTALLED_AT = new Date("2026-11-25T10:00:00.000Z");
const FLOOR_TOKEN = "floor-shared-token";
const FLOOR_URL = "http://floor.test";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

interface RecordedRunStart {
  runId: string;
  startKind: "person" | "event" | "schedule";
  actorGithubId: string | null;
  githubRepoId: string;
}

describe("POST /api/floor/git-credential run-start permission gate (FR-081, FR-082, FR-210, FR-213, FR-219)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.FLOOR_GIT_CREDENTIAL_TOKEN = FLOOR_TOKEN;
    process.env.FLOOR_API_URL = FLOOR_URL;
    process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
    process.env.GITHUB_APP_ID = "12345";
    process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
    process.env.GITHUB_APP_INSTALLATION_ID = "42";
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  it("asks GitHub as the App for the starter's level and mints the requested access when a person-started run's starter has write", async () => {
    const harness = await createHarness({
      runStarts: [
        {
          runId: "run-person-write",
          startKind: "person",
          actorGithubId: "123",
          githubRepoId: "2002",
        },
      ],
      usersById: { "123": "alice" },
      permissionsByLogin: { alice: "write" },
    });

    const response = await requestCredential(
      harness.server,
      "run-person-write",
      "write",
    );

    expect({
      statusCode: response.statusCode,
      body: response.result,
      permissionChecks: harness.permissionChecks,
      mintedPodTokens: harness.mintedPodTokens,
      cancelledRuns: harness.cancelledRuns,
    }).toEqual({
      statusCode: 200,
      body: { username: "x-access-token", password: "ghs_inst_42" },
      permissionChecks: ["acme/app:alice"],
      mintedPodTokens: [
        {
          contents: "write",
          pull_requests: "write",
          issues: "write",
          workflows: "write",
          metadata: "read",
        },
      ],
      cancelledRuns: [],
    });
  });

  it("refuses 403, mints no token, and cancels the run when the person who started it has GitHub permission below write", async () => {
    const harness = await createHarness({
      runStarts: [
        {
          runId: "run-person-read",
          startKind: "person",
          actorGithubId: "123",
          githubRepoId: "2002",
        },
      ],
      usersById: { "123": "alice" },
      permissionsByLogin: { alice: "read" },
    });

    const response = await requestCredential(
      harness.server,
      "run-person-read",
      "write",
    );

    expect({
      statusCode: response.statusCode,
      permissionChecks: harness.permissionChecks,
      mintedPodTokens: harness.mintedPodTokens,
      cancelledRuns: harness.cancelledRuns,
    }).toEqual({
      statusCode: 403,
      permissionChecks: ["acme/app:alice"],
      mintedPodTokens: [],
      cancelledRuns: ["run-person-read"],
    });
  });

  it("checks the event author's GitHub permission for an event-started run, minting on write and refusing plus cancelling on read", async () => {
    const harness = await createHarness({
      runStarts: [
        {
          runId: "run-event-write",
          startKind: "event",
          actorGithubId: "456",
          githubRepoId: "2002",
        },
        {
          runId: "run-event-read",
          startKind: "event",
          actorGithubId: "789",
          githubRepoId: "2002",
        },
      ],
      usersById: { "456": "bob", "789": "carol" },
      permissionsByLogin: { bob: "write", carol: "read" },
    });

    const allowed = await requestCredential(
      harness.server,
      "run-event-write",
      "write",
    );
    const denied = await requestCredential(
      harness.server,
      "run-event-read",
      "write",
    );

    expect({
      allowedStatus: allowed.statusCode,
      deniedStatus: denied.statusCode,
      permissionChecks: harness.permissionChecks,
      mintedContents: harness.mintedPodTokens.map((p) => p.contents),
      cancelledRuns: harness.cancelledRuns,
    }).toEqual({
      allowedStatus: 200,
      deniedStatus: 403,
      permissionChecks: ["acme/app:bob", "acme/app:carol"],
      mintedContents: ["write"],
      cancelledRuns: ["run-event-read"],
    });
  });

  it("treats an event-started run with no resolvable actor as below write, minting no token and cancelling the run", async () => {
    const harness = await createHarness({
      runStarts: [
        {
          runId: "run-event-no-actor",
          startKind: "event",
          actorGithubId: null,
          githubRepoId: "2002",
        },
      ],
      usersById: {},
      permissionsByLogin: {},
    });

    const response = await requestCredential(
      harness.server,
      "run-event-no-actor",
      "read",
    );

    expect({
      statusCode: response.statusCode,
      mintedPodTokens: harness.mintedPodTokens,
      cancelledRuns: harness.cancelledRuns,
    }).toEqual({
      statusCode: 403,
      mintedPodTokens: [],
      cancelledRuns: ["run-event-no-actor"],
    });
  });

  it("mints write for an event run whose actor 9001 is the bot user of Lore's own App, asking GitHub for no collaborator level and cancelling nothing", async () => {
    vi.mocked(loreAppLogin).mockResolvedValue("lore-agent[bot]");
    const harness = await createHarness({
      runStarts: [
        {
          runId: "run-own-app",
          startKind: "event",
          actorGithubId: "9001",
          githubRepoId: "2002",
        },
      ],
      usersById: { "9001": "lore-agent[bot]" },
      permissionsByLogin: {},
    });

    const response = await requestCredential(
      harness.server,
      "run-own-app",
      "write",
    );

    expect({
      statusCode: response.statusCode,
      permissionChecks: harness.permissionChecks,
      mintedContents: harness.mintedPodTokens.map((p) => p.contents),
      cancelledRuns: harness.cancelledRuns,
    }).toEqual({
      statusCode: 200,
      permissionChecks: [],
      mintedContents: ["write"],
      cancelledRuns: [],
    });
  });

  it("refuses a runId with no recorded start as 403 run_start_unknown without minting, while minting for a schedule run without a user permission check", async () => {
    const harness = await createHarness({
      runStarts: [
        {
          runId: "run-schedule",
          startKind: "schedule",
          actorGithubId: null,
          githubRepoId: "2002",
        },
      ],
      usersById: {},
      permissionsByLogin: {},
    });

    const unknown = await requestCredential(
      harness.server,
      "run-never-recorded",
      "read",
    );
    const scheduled = await requestCredential(
      harness.server,
      "run-schedule",
      "write",
    );

    expect({
      unknownStatus: unknown.statusCode,
      unknownBody: unknown.result,
      scheduledStatus: scheduled.statusCode,
      permissionChecks: harness.permissionChecks,
      cancelledRuns: harness.cancelledRuns,
    }).toEqual({
      unknownStatus: 403,
      unknownBody: { error: "run_start_unknown" },
      scheduledStatus: 200,
      permissionChecks: [],
      cancelledRuns: [],
    });
  });

  it("keeps minting git credentials for a person-started run after its starter signs out", async () => {
    const harness = await createHarness({
      runStarts: [
        {
          runId: "run-after-logout",
          startKind: "person",
          actorGithubId: "123",
          githubRepoId: "2002",
        },
      ],
      usersById: { "123": "alice" },
      permissionsByLogin: { alice: "write" },
      starterSessionToken: STARTER_SESSION_TOKEN,
    });

    const beforeLogout = await requestMe(harness.server, STARTER_SESSION_TOKEN);
    const logout = await requestLogout(harness.server, STARTER_SESSION_TOKEN);
    const afterLogout = await requestMe(harness.server, STARTER_SESSION_TOKEN);
    const credential = await requestCredential(
      harness.server,
      "run-after-logout",
      "write",
    );

    expect({
      beforeLogout: beforeLogout.statusCode,
      logout: logout.statusCode,
      afterLogout: afterLogout.statusCode,
      credentialStatus: credential.statusCode,
      permissionChecks: harness.permissionChecks,
      cancelledRuns: harness.cancelledRuns,
    }).toEqual({
      beforeLogout: 200,
      logout: 200,
      afterLogout: 401,
      credentialStatus: 200,
      permissionChecks: ["acme/app:alice"],
      cancelledRuns: [],
    });
  });
});

describe("POST /api/floor/git-credential for a run the floor's own schedule started (FR-050, FR-051)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.FLOOR_GIT_CREDENTIAL_TOKEN = FLOOR_TOKEN;
    process.env.FLOOR_API_URL = FLOOR_URL;
    process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
    process.env.GITHUB_APP_ID = "12345";
    process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
    process.env.GITHUB_APP_INSTALLATION_ID = "42";
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  it("mints the requested access for a run with no recorded start when the floor says its schedule started it, and audits the schedule's name", async () => {
    const harness = await createHarness(NOTHING_RECORDED);

    const response = await requestCredential(
      harness.server,
      "run-floor-schedule",
      "write",
      { kind: "schedule", name: "nightly-digest" },
    );

    expect({
      statusCode: response.statusCode,
      body: response.result,
      permissionChecks: harness.permissionChecks,
      mintedContents: harness.mintedPodTokens.map((p) => p.contents),
      cancelledRuns: harness.cancelledRuns,
      audits: harness.audits,
    }).toEqual({
      statusCode: 200,
      body: { username: "x-access-token", password: "ghs_inst_42" },
      permissionChecks: [],
      mintedContents: ["write"],
      cancelledRuns: [],
      audits: [
        {
          repo: "acme/app",
          actor: "floor",
          payload: { access: "write", floor_schedule: "nightly-digest" },
        },
      ],
    });
  });

  it("uses its own record and ignores a schedule start the request claims: a recorded starter below write is refused 403 starter_below_write, mints nothing and has its run cancelled", async () => {
    const harness = await createHarness({
      runStarts: [
        {
          runId: "run-person-read",
          startKind: "person",
          actorGithubId: "123",
          githubRepoId: "2002",
        },
      ],
      usersById: { "123": "alice" },
      permissionsByLogin: { alice: "read" },
    });

    const response = await requestCredential(
      harness.server,
      "run-person-read",
      "write",
      { kind: "schedule", name: "nightly-digest" },
    );

    expect({
      statusCode: response.statusCode,
      body: response.result,
      permissionChecks: harness.permissionChecks,
      mintedPodTokens: harness.mintedPodTokens,
      cancelledRuns: harness.cancelledRuns,
      audits: harness.audits,
    }).toEqual({
      statusCode: 403,
      body: { error: "starter_below_write" },
      permissionChecks: ["acme/app:alice"],
      mintedPodTokens: [],
      cancelledRuns: ["run-person-read"],
      audits: [],
    });
  });

  it("audits no schedule name for a run it recorded itself, whatever start the request carries", async () => {
    const harness = await createHarness({
      runStarts: [
        {
          runId: "run-schedule",
          startKind: "schedule",
          actorGithubId: null,
          githubRepoId: "2002",
        },
      ],
      usersById: {},
      permissionsByLogin: {},
    });

    const response = await requestCredential(
      harness.server,
      "run-schedule",
      "read",
      { kind: "schedule", name: "claimed-by-the-request" },
    );

    expect({
      statusCode: response.statusCode,
      audits: harness.audits,
    }).toEqual({
      statusCode: 200,
      audits: [
        { repo: "acme/app", actor: "floor", payload: { access: "read" } },
      ],
    });
  });

  it("keeps refusing a run with no recorded start as 403 run_start_unknown when the floor says a service started it", async () => {
    const harness = await createHarness(NOTHING_RECORDED);

    const response = await requestCredential(
      harness.server,
      "run-never-recorded",
      "read",
      { kind: "service" },
    );

    expect({
      statusCode: response.statusCode,
      body: response.result,
      mintedPodTokens: harness.mintedPodTokens,
      audits: harness.audits,
    }).toEqual({
      statusCode: 403,
      body: { error: "run_start_unknown" },
      mintedPodTokens: [],
      audits: [],
    });
  });

  it("refuses a schedule-started run with no recorded start as 403 run_repo_mismatch and mints nothing when the floor's own record of the run names another repository", async () => {
    const harness = await createHarness(NOTHING_RECORDED);

    const response = await requestCredential(
      harness.server,
      `${OTHER_REPO_RUN}-1`,
      "read",
      { kind: "schedule", name: "nightly-digest" },
    );

    expect({
      statusCode: response.statusCode,
      body: response.result,
      mintedPodTokens: harness.mintedPodTokens,
      audits: harness.audits,
    }).toEqual({
      statusCode: 403,
      body: { error: "run_repo_mismatch" },
      mintedPodTokens: [],
      audits: [],
    });
  });

  it("refuses with 400 and mints nothing a start that is neither a named schedule nor a service", async () => {
    const harness = await createHarness(NOTHING_RECORDED);
    const malformed: unknown[] = [
      "schedule",
      { kind: "schedule" },
      { kind: "schedule", name: "" },
      { kind: "schedule", name: "n".repeat(201) },
      { kind: "person", name: "alice" },
      {},
    ];
    const statuses: number[] = [];

    for (const start of malformed) {
      const response = await requestCredential(
        harness.server,
        "run-floor-schedule",
        "read",
        start,
      );

      statuses.push(response.statusCode);
    }

    expect({ statuses, mintedPodTokens: harness.mintedPodTokens }).toEqual({
      statuses: [400, 400, 400, 400, 400, 400],
      mintedPodTokens: [],
    });
  });
});

const NOTHING_RECORDED = {
  runStarts: [],
  usersById: {},
  permissionsByLogin: {},
};

const OTHER_REPO_RUN = "run-of-other-repo";

const STARTER_SESSION_TOKEN = "starter-session-token";

interface FakePoolState {
  installations: InMemoryGithubInstallations;
  runStarts: RecordedRunStart[];
  session: { tokenHash: string; active: boolean } | null;
  audits: AuditedMint[];
}

interface AuditedMint {
  repo: string;
  actor: string;
  payload: unknown;
}

async function requestMe(
  server: ReturnType<typeof buildServer>,
  token: string,
) {
  return server.inject({
    method: "GET",
    url: "/api/auth/me",
    headers: { authorization: `Bearer ${token}` },
  });
}

async function requestLogout(
  server: ReturnType<typeof buildServer>,
  token: string,
) {
  return server.inject({
    method: "POST",
    url: "/api/auth/logout",
    headers: { authorization: `Bearer ${token}` },
  });
}

async function requestCredential(
  server: ReturnType<typeof buildServer>,
  runId: string,
  access: "read" | "write",
  start?: unknown,
) {
  return server.inject({
    method: "POST",
    url: "/api/floor/git-credential",
    headers: { authorization: `Bearer ${FLOOR_TOKEN}` },
    payload: {
      repoUrl: "https://github.com/acme/app",
      access,
      runId,
      visitId: `visit-of-${runId}`,
      ...(start === undefined ? {} : { start }),
    },
  });
}

const STARTER_SESSION_HASH =
  "c3a660c2b5a5b40169adb8e25f0c4f25f63a67695a37ad3aad5640a2911f1df9";

async function createHarness(options: {
  runStarts: RecordedRunStart[];
  usersById: Record<string, string>;
  permissionsByLogin: Record<string, string>;
  starterSessionToken?: string;
}) {
  const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);

  await installations.upsert({
    installationId: "42",
    accountLogin: "acme",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });

  const audits: AuditedMint[] = [];
  const pool = createPool({
    installations,
    audits,
    runStarts: options.runStarts,
    session: options.starterSessionToken
      ? { tokenHash: STARTER_SESSION_HASH, active: true }
      : null,
  });
  const permissionChecks: string[] = [];
  const mintedPodTokens: Array<Record<string, string>> = [];
  const cancelledRuns: string[] = [];

  globalThis.fetch = createFetch({
    usersById: options.usersById,
    permissionsByLogin: options.permissionsByLogin,
    permissionChecks,
    mintedPodTokens,
    cancelledRuns,
  });

  return {
    server: buildServer(() => pool as never),
    permissionChecks,
    mintedPodTokens,
    cancelledRuns,
    audits,
  };
}

function createPool(state: FakePoolState) {
  const pool = makePool();

  pool.query.mockImplementation((rawSql: string, params: unknown[] = []) =>
    queryFakePool(state, String(rawSql), params),
  );
  Object.assign(pool, {
    connect: async () => ({
      query: pool.query,
      release: () => undefined,
    }),
  });

  return pool;
}

async function queryFakePool(
  state: FakePoolState,
  sql: string,
  params: unknown[],
) {
  if (sql.includes("pipeline.api_tokens")) {
    return queryStarterSession(state.session, sql, params);
  }

  if (sql.includes("lore.github_installations")) {
    return queryInstallationRow(state.installations, params);
  }

  if (sql.includes("lore.run_starts")) {
    return queryRunStartRow(state.runStarts, params);
  }

  if (sql.includes("pipeline.audit_log")) {
    return recordAudit(state.audits, params);
  }

  if (sql.includes("lore.repos")) {
    return {
      rows: [{ found: 1, github_id: "2002", id_count: 1 }],
      rowCount: 1,
    };
  }

  return { rows: [], rowCount: 0 };
}

function recordAudit(audits: AuditedMint[], params: unknown[]) {
  audits.push({
    repo: String(params[0]),
    actor: String(params[1]),
    payload: JSON.parse(String(params[2])),
  });

  return { rows: [], rowCount: 1 };
}

function queryStarterSession(
  session: FakePoolState["session"],
  sql: string,
  params: unknown[],
) {
  if (!matchesSessionHash(session, params)) {
    return { rows: [], rowCount: 0 };
  }

  if (sql.includes("SET revoked_at")) {
    session.active = false;

    return { rows: [], rowCount: 1 };
  }

  return session.active
    ? { rows: [starterSessionRow()], rowCount: 1 }
    : { rows: [], rowCount: 0 };
}

function matchesSessionHash(
  session: FakePoolState["session"],
  params: unknown[],
): session is NonNullable<FakePoolState["session"]> {
  return session !== null && String(params[0] ?? "") === session.tokenHash;
}

function starterSessionRow() {
  return {
    id: "sess-starter-123",
    scopes: ["read", "write", "task"],
    kind: "user",
    login: "alice",
    displayName: "Alice",
    avatarUrl: null,
    repos: ["acme/app"],
    github_repo_ids: [],
    github_id: "123",
    githubRepoId: null,
    membership_checked_at: INSTALLED_AT,
    reposRefreshedAt: INSTALLED_AT,
    encryptedTokens: "sealed-session-pair",
    startedAt: INSTALLED_AT,
    expiresAt: null,
  };
}

async function queryInstallationRow(
  installations: InMemoryGithubInstallations,
  params: unknown[],
) {
  const row = await installations.findByAccount(String(params[0] ?? ""));

  return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
}

function queryRunStartRow(runStarts: RecordedRunStart[], params: unknown[]) {
  const runId = String(params[0] ?? "");
  const found = runStarts.find((entry) => entry.runId === runId);

  if (!found) {
    return { rows: [], rowCount: 0 };
  }

  return {
    rows: [
      {
        run_id: found.runId,
        start_kind: found.startKind,
        actor_github_id: found.actorGithubId,
        github_repo_id: found.githubRepoId,
        created_at: INSTALLED_AT,
      },
    ],
    rowCount: 1,
  };
}

function createFetch(options: {
  usersById: Record<string, string>;
  permissionsByLogin: Record<string, string>;
  permissionChecks: string[];
  mintedPodTokens: Array<Record<string, string>>;
  cancelledRuns: string[];
}): typeof fetch {
  return async (input, init) => {
    const req = await readFetchRequest(input, init);
    const url = new URL(req.url);

    if (url.origin === FLOOR_URL) {
      return handleFloor(url, req.method, options.cancelledRuns);
    }

    if (url.hostname === "api.github.com") {
      return handleGithub(url, req.method, req.bodyText, options);
    }

    return new Response("not found", { status: 404 });
  };
}

async function readFetchRequest(
  input: string | URL | Request,
  init: RequestInit | undefined,
): Promise<{ url: string; method: string; bodyText: string }> {
  if (input instanceof Request) {
    return readRequestObject(input, init);
  }

  return {
    url: String(input),
    method: (init?.method ?? "GET").toUpperCase(),
    bodyText: typeof init?.body === "string" ? init.body : "",
  };
}

async function readRequestObject(
  request: Request,
  init: RequestInit | undefined,
): Promise<{ url: string; method: string; bodyText: string }> {
  return {
    url: request.url,
    method: (init?.method ?? request.method).toUpperCase(),
    bodyText: await request.clone().text(),
  };
}

function handleFloor(
  url: URL,
  method: string,
  cancelledRuns: string[],
): Response {
  return (
    (method === "GET" ? handleFloorRead(url) : null) ??
    handleFloorCancel(url, method, cancelledRuns) ??
    jsonResponse({ title: "Not Found", status: 404 }, 404)
  );
}

function handleFloorRead(url: URL): Response | null {
  const getMatch = /^\/assembly-runs\/([^/]+)$/.exec(url.pathname);

  if (getMatch) {
    return jsonResponse(openRun(getMatch[1]));
  }

  const visitMatch = /^\/station-runs\/([^/]+)$/.exec(url.pathname);

  return visitMatch ? jsonResponse(openVisit(visitMatch[1])) : null;
}

function openRun(runId: string): Record<string, unknown> {
  return {
    run: {
      id: runId,
      lineId: "code-review",
      lineHash: "h1",
      repo: runId.startsWith(OTHER_REPO_RUN)
        ? "github.com/acme/other"
        : "github.com/acme/app",
      subjectKey: null,
      startItems: {},
      outcome: null,
      reason: null,
      createdAt: "2026-11-25T10:00:00.000Z",
      finishedAt: null,
    },
    bag: {},
  };
}

function handleFloorCancel(
  url: URL,
  method: string,
  cancelledRuns: string[],
): Response | null {
  const cancelMatch = /^\/assembly-runs\/([^/]+)\/cancel$/.exec(url.pathname);

  if (method !== "POST" || !cancelMatch) {
    return null;
  }
  cancelledRuns.push(cancelMatch[1]);

  return jsonResponse({ id: cancelMatch[1] });
}

function openVisit(visitId: string): Record<string, unknown> {
  return {
    id: visitId,
    runId: visitId.replace(/^visit-of-/, ""),
    nodeId: "review",
    iteration: 1,
    stationHash: null,
    agentDefinitionHash: null,
    brief: { needs: {}, writes: [], prompt: "" },
    report: null,
    worker: null,
    requestedBy: null,
    branch: null,
    deadline: null,
    openedAt: "2026-11-25T10:00:00.000Z",
    finishedAt: null,
    resumedFrom: null,
    agentSettings: null,
    cost: null,
  };
}

function handleGithub(
  url: URL,
  method: string,
  bodyText: string,
  options: {
    usersById: Record<string, string>;
    permissionsByLogin: Record<string, string>;
    permissionChecks: string[];
    mintedPodTokens: Array<Record<string, string>>;
  },
): Response {
  const tokenReply = handleAccessTokenMint(
    url,
    method,
    bodyText,
    options.mintedPodTokens,
  );

  if (tokenReply) {
    return tokenReply;
  }

  return handleGithubReads(url, method, options);
}

function handleAccessTokenMint(
  url: URL,
  method: string,
  bodyText: string,
  mintedPodTokens: Array<Record<string, string>>,
): Response | null {
  if (
    method !== "POST" ||
    !/\/app\/installations\/\d+\/access_tokens/.test(url.pathname)
  ) {
    return null;
  }

  const body = bodyText
    ? (JSON.parse(bodyText) as { permissions?: Record<string, string> })
    : {};

  if (body.permissions) {
    mintedPodTokens.push(body.permissions);
  }

  return jsonResponse(
    { token: "ghs_inst_42", expires_at: "2099-01-01T00:00:00Z" },
    201,
  );
}

function handleGithubReads(
  url: URL,
  method: string,
  options: {
    usersById: Record<string, string>;
    permissionsByLogin: Record<string, string>;
    permissionChecks: string[];
  },
): Response {
  if (method !== "GET") {
    return jsonResponse({ message: "Not Found" }, 404);
  }

  if (url.pathname === "/repos/acme/app") {
    return jsonResponse({
      id: 2002,
      name: "app",
      full_name: "acme/app",
      owner: { id: 2001, login: "acme" },
      default_branch: "main",
    });
  }

  return (
    handleUserRead(url, options.usersById) ??
    handleLoginRead(url, options.usersById) ??
    handlePermissionRead(url, options) ??
    jsonResponse({ message: "Not Found" }, 404)
  );
}

function handleUserRead(
  url: URL,
  usersById: Record<string, string>,
): Response | null {
  const userMatch = /^\/user\/(\d+)$/.exec(url.pathname);

  if (!userMatch) {
    return null;
  }
  const login = usersById[userMatch[1]];

  return login
    ? jsonResponse({ id: Number(userMatch[1]), login })
    : jsonResponse({ message: "Not Found" }, 404);
}

function handleLoginRead(
  url: URL,
  usersById: Record<string, string>,
): Response | null {
  const loginMatch = /^\/users\/([^/]+)$/.exec(url.pathname);

  if (!loginMatch) {
    return null;
  }
  const login = decodeURIComponent(loginMatch[1]);
  const id = Object.keys(usersById).find((key) => usersById[key] === login);

  return id
    ? jsonResponse({ id: Number(id), login })
    : jsonResponse({ message: "Not Found" }, 404);
}

function handlePermissionRead(
  url: URL,
  options: {
    permissionsByLogin: Record<string, string>;
    permissionChecks: string[];
  },
): Response | null {
  const permMatch =
    /^\/repos\/([^/]+\/[^/]+)\/collaborators\/([^/]+)\/permission$/.exec(
      url.pathname,
    );

  if (!permMatch) {
    return null;
  }
  options.permissionChecks.push(`${permMatch[1]}:${permMatch[2]}`);

  return jsonResponse({
    permission: options.permissionsByLogin[permMatch[2]] ?? "none",
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
