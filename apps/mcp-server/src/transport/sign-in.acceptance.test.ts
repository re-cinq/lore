import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  dumpSessionLog,
  getSessionLog,
} from "@re-cinq/lore-server-core/platform/session-tracker.js";
import { buildMcpServer, type ServerMode } from "./build-mcp-server.js";

vi.mock("../work/auth/session-store.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../work/auth/session-store.js")>();

  return {
    ...actual,
    createSessionStore: (
      options?: Parameters<typeof actual.createSessionStore>[0],
    ) => actual.createSessionStore({ ...options, platform: "linux" }),
  };
});

const API_URL = "https://lore-api.example.com";
const OTHER_API_URL = "https://other.example.com";
const LEGACY_TOKEN = "legacy-token";
const LEGACY_GIT_TOKEN = "legacy-git-token";
const PAIR_SECRET = "pair-secret-1";
const PAIR_SESSION = "lore_pair_session_1";
const FIXED_START = new Date("2026-11-26T10:00:00.000Z");
const FIXED_EXPIRY = "2026-11-26T10:10:00.000Z";
const SIGN_IN_PROMPT =
  "Not signed in to Lore. Call lore_sign_in and show the person the code and the link it returns.";

const sandbox = await vi.hoisted(async () => {
  const {
    mkdirSync: makeDir,
    mkdtempSync: makeTemp,
    writeFileSync: write,
  } = await import("node:fs");
  const { tmpdir: osTmp } = await import("node:os");
  const { join: joinPath } = await import("node:path");
  const root = makeTemp(joinPath(osTmp(), "lore-mcp-signin-"));
  const home = joinPath(root, "home");
  const checkout = joinPath(root, "checkout");

  makeDir(joinPath(home, ".lore"), { recursive: true });
  makeDir(joinPath(checkout, "scripts"), { recursive: true });
  makeDir(joinPath(checkout, ".lore"), { recursive: true });
  write(
    joinPath(checkout, "scripts", "lore-update.sh"),
    `echo rebuilt${String.fromCharCode(10)}`,
  );
  const quote = String.fromCharCode(34);
  const slash = String.fromCharCode(92);

  write(
    joinPath(checkout, ".lore", "test-commands.yml"),
    [
      `list: ${quote}echo '[]'${quote}`,
      `run: ${quote}echo '{${slash}${quote}passed${slash}${quote}:true,${slash}${quote}covered${slash}${quote}:[]}'${quote}`,
      "",
    ].join(String.fromCharCode(10)),
  );
  process.env.HOME = home;
  process.env.CONTEXT_PATH = checkout;

  return { root, home, checkout };
});

interface RecordedRequest {
  method: string;
  path: string;
  authorization: string | null;
  body: unknown;
}

type FakeReply = { status: number; body?: unknown } | { drop: true };

interface FakeLoreControls {
  requests: RecordedRequest[];
  on: (key: string, handler: (request: RecordedRequest) => FakeReply) => void;
  answer: (key: string, body: unknown, status?: number) => void;
  drop: (key: string) => void;
}

interface KeychainHarness {
  gitConfig: string;
  secretToolLog: string;
  api: FakeLoreControls;
  claimCalls: () => number;
  spies: Array<{ mock: { calls: unknown[][] } }>;
}

const tempDirs: string[] = [];

describe("Local MCP server pairing sign-in and session storage (FR-102, FR-417, FR-353, FR-355, FR-356, FR-361, FR-362, FR-412 to FR-415)", () => {
  const originalCwd = process.cwd();

  beforeEach(() => {
    resetSandboxHome();
    stubBaseEnv();
  });

  afterEach(() => {
    process.chdir(originalCwd);
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    cleanupTempDirs();
  });

  afterAll(() => {
    rmSync(sandbox.root, { recursive: true, force: true });
  });

  it("signs in via pairing without waiting, stores the session in the OS credential store without leaking it, unsets global git lore.ingest-token, and sends the session across processes", async () => {
    vi.useFakeTimers({
      now: FIXED_START,
      toFake: ["setTimeout", "clearTimeout", "Date"],
    });
    const harness = setupKeychainSignInHarness();
    const client = await connectClient("full");
    const firstSignIn = await callToolText(client, "lore_sign_in");
    const claimsAfterSignIn = harness.claimCalls();
    const gitTokenWhilePending = readGitConfig(
      harness.gitConfig,
      "lore.ingest-token",
    );
    const secondSignIn = await callToolText(client, "lore_sign_in");
    const expectedPrompt = `Sign in to Lore: open https://lore.example/auth/pair?code=ABCD2345 and confirm the code ABCD2345.${String.fromCharCode(10)}The code expires at 2026-11-26T10:10:00.000Z. This server signs in by itself once you confirm. Then call the tool you wanted again.`;

    expect({
      firstSignIn,
      secondSignIn,
      claimsAfterSignIn,
      gitTokenWhilePending,
      signInContainsSecret: containsAny(firstSignIn, [
        PAIR_SECRET,
        PAIR_SESSION,
      ]),
    }).toEqual({
      firstSignIn: expectedPrompt,
      secondSignIn: expectedPrompt,
      claimsAfterSignIn: 0,
      gitTokenWhilePending: LEGACY_GIT_TOKEN,
      signInContainsSecret: false,
    });

    await advanceUntilClaimedAndGitUnset(harness.gitConfig);
    await exerciseSignedInToolsAcrossProcesses(client);
    const signedInStatus = await callToolText(client, "lore_sign_in");

    dumpSessionLog(join(sandbox.home, ".lore", "last-session.json"));

    expect(readKeychainFlowSummary(harness, signedInStatus)).toEqual({
      claimCalls: 2,
      pairingPostCount: 1,
      pairingPostBody: { client_kind: "mcp-server" },
      pairingPostAuth: null,
      signedInStatus: "Signed in to Lore as alice.",
      readerAuths: [
        `Bearer ${PAIR_SESSION}`,
        `Bearer ${PAIR_SESSION}`,
        `Bearer ${PAIR_SESSION}`,
        `Bearer ${PAIR_SESSION}`,
      ],
      sentLegacy: false,
      gitApiUrlAfter: "http://x",
      sessionFileExists: false,
    });
    expect(readLeakChecks(harness)).toEqual({
      storedInKeychain: true,
      leaksInConsole: false,
      leaksInSessionLog: false,
      leaksInEnv: false,
      ingestEnvKept: LEGACY_TOKEN,
      leakedFilesCount: 0,
      leaksInGitConfig: false,
    });
  });

  it("falls back to mode 0600 session.json when no OS credential store works, refuses symlinks, scopes sessions by API URL, and clears expired or 401 sessions", async () => {
    vi.useFakeTimers({
      now: FIXED_START,
      toFake: ["setTimeout", "clearTimeout", "Date"],
    });
    const fallback = await startFallbackSignIn();

    expect(fallback.fallbackSignIn).toBe(
      `Sign in to Lore: open ${API_URL}/auth/pair?code=CODE0001 and confirm the code CODE0001.${String.fromCharCode(10)}The code expires at ${FIXED_EXPIRY}. This server signs in by itself once you confirm. Then call the tool you wanted again.`,
    );

    await vi.advanceTimersByTimeAsync(2_100);
    vi.useRealTimers();
    await vi.waitUntil(() =>
      readFileSync(fallback.sessionPath, "utf8").includes(PAIR_SESSION),
    );

    const dirMode = statSync(join(sandbox.home, ".lore")).mode & 0o777;
    const fileMode = statSync(fallback.sessionPath).mode & 0o777;
    const storedJson = JSON.parse(
      readFileSync(fallback.sessionPath, "utf8"),
    ) as unknown;
    const otherReply = await queryMemoryAgainstApi(OTHER_API_URL);

    expect({
      dirMode,
      fileMode,
      storedJson,
      otherReply,
    }).toEqual({
      dirMode: 0o700,
      fileMode: 0o600,
      storedJson: { sessions: { [API_URL]: { token: PAIR_SESSION } } },
      otherReply: SIGN_IN_PROMPT,
    });

    vi.stubEnv("LORE_API_URL", API_URL);
    vi.useFakeTimers({
      now: FIXED_START,
      toFake: ["setTimeout", "clearTimeout", "Date"],
    });
    const rejectedClient = await connectClient("full");
    const { stoppedOn401, stoppedOnExpiry } =
      await exerciseRejectedAndExpiredPairings(
        rejectedClient,
        fallback.requests,
      );
    const symlinkTarget = replaceSessionWithSymlink(fallback.sessionPath);
    const fourthSignIn = await callToolText(rejectedClient, "lore_sign_in");

    expect({
      stoppedOn401,
      stoppedOnExpiry,
      fourthCode: fourthSignIn.includes("CODE0004"),
      sessionStillSymlink: lstatSync(fallback.sessionPath).isSymbolicLink(),
      symlinkTargetContent: readFileSync(symlinkTarget, "utf8"),
    }).toEqual({
      stoppedOn401: 1,
      stoppedOnExpiry: 0,
      fourthCode: true,
      sessionStillSymlink: true,
      symlinkTargetContent: "untouched",
    });
  });

  it("refuses to send legacy tokens when pairing is on without a session, leaves local-only tools un-gated, and signs out by calling logout and deleting the session", async () => {
    process.chdir(sandbox.checkout);
    const harness = setupGateAndSignOutHarness();
    const client = await connectClient("full");
    const replies = await callGatedAndLocalTools(client);

    expect({
      ...replies,
      ...summarizeProbeOnlyRequests(harness.api.requests),
    }).toEqual({
      memoryReply: SIGN_IN_PROMPT,
      tasksReply: SIGN_IN_PROMPT,
      ingestReply: SIGN_IN_PROMPT,
      updateHasPrompt: false,
      listTestsHasPrompt: false,
      runTestHasPrompt: false,
      availableCount: 1,
      availableAuth: null,
      toolApiCalls: [],
    });

    storeSessionInSecretTool(API_URL, PAIR_SESSION);
    const signedInClient = await connectClient("full");
    const signOutReply = await callToolText(signedInClient, "lore_sign_out");
    const afterSignOutMemory = await callToolText(
      signedInClient,
      "lore_search_memory",
      { query: "after-sign-out", repo: "acme/widgets", backend: "lore" },
    );
    const failingSignOutReply = await exerciseSignOutWhenLogoutDrops(
      harness.api,
    );

    expect({
      signOutReply,
      logoutAuth: requestsMatching(
        harness.api.requests,
        "POST",
        "/api/auth/logout",
      )[0]?.authorization,
      clearedKeychain: readFileSync(harness.secretToolLog, "utf8").includes(
        `ARGS:clear service lore-session account ${API_URL}`,
      ),
      afterSignOutMemory,
      failingSignOutReply,
      sessionJsonAfterDrop: JSON.parse(
        readFileSync(join(sandbox.home, ".lore", "session.json"), "utf8"),
      ) as unknown,
    }).toEqual({
      signOutReply: "Signed out of Lore.",
      logoutAuth: `Bearer ${PAIR_SESSION}`,
      clearedKeychain: true,
      afterSignOutMemory: SIGN_IN_PROMPT,
      failingSignOutReply: "Signed out of Lore.",
      sessionJsonAfterDrop: { sessions: {} },
    });
  });

  it("keeps using LORE_INGEST_TOKEN when pairing is off, unreachable, or LORE_API_URL is unset, and leaves agent gateway mode unchanged", async () => {
    installFailingSecretTool();
    writeSessionFile(API_URL, PAIR_SESSION);
    const api = setupFakeLoreApi();

    api.answer("GET /api/auth/pairings/available", { available: false });
    api.answer("POST /api/memory", { results: [] });

    const fullClient = await connectClient("full");

    await callToolText(fullClient, "lore_search_memory", {
      query: "legacy",
      repo: "acme/widgets",
      backend: "lore",
    });
    const unavailableSignIn = await callToolText(fullClient, "lore_sign_in");
    const afterProbeRecovery = await exerciseFlakyProbeRecovery(api);

    expect({
      unavailableSignIn,
      afterProbeRecovery,
      fullInstructionsHasSignIn: (fullClient.getInstructions() ?? "").includes(
        "lore_sign_in",
      ),
    }).toEqual({
      unavailableSignIn:
        "This Lore install does not offer pairing sign-in. The server keeps using LORE_INGEST_TOKEN.",
      afterProbeRecovery: SIGN_IN_PROMPT,
      fullInstructionsHasSignIn: true,
    });

    const agentSummary = await exerciseAgentModeClient();
    const offlineSummary = await exerciseOfflineWrite(api.requests);

    expect({
      memoryAuths: api.requests
        .filter((request) => request.path === "/api/memory")
        .map((request) => request.authorization),
      availableCountOnFlaky: api.requests.filter(
        (request) => request.path === "/api/auth/pairings/available",
      ).length,
      ...agentSummary,
      ...offlineSummary,
    }).toEqual({
      memoryAuths: [
        `Bearer ${LEGACY_TOKEN}`,
        `Bearer ${LEGACY_TOKEN}`,
        `Bearer ${LEGACY_TOKEN}`,
      ],
      availableCountOnFlaky: 3,
      agentHasSignIn: false,
      agentHasSignOut: false,
      agentInstructionsHasSignIn: false,
      offlineHttpCalls: 0,
      offlineWriteKey: "offline/note",
    });
  });

  it("refuses an API tool when lore-api answers 401 for the stored session, sends neither it nor the legacy token, and deletes it", async () => {
    setupGitConfig({ "lore.ingest-token": LEGACY_GIT_TOKEN });
    installFailingSecretTool();
    const api = setupFakeLoreApi();

    api.answer("GET /api/auth/pairings/available", { available: true });
    api.answer("GET /api/auth/me", { error: "unauthorized" }, 401);
    api.answer("POST /api/memory", { results: [] });
    const sessionPath = writeSessionFile(API_URL, "lore_made_up_session");

    const client = await connectClient("full");
    const reply = await callToolText(client, "lore_search_memory", {
      query: "revoked",
      repo: "acme/widgets",
      backend: "lore",
    });

    expect({
      reply,
      memoryRequests: requestsMatching(api.requests, "POST", "/api/memory"),
      legacySent: hasAnyToken(api.requests, [LEGACY_TOKEN, LEGACY_GIT_TOKEN]),
      stored: JSON.parse(readFileSync(sessionPath, "utf8")) as unknown,
    }).toEqual({
      reply: SIGN_IN_PROMPT,
      memoryRequests: [],
      legacySent: false,
      stored: { sessions: {} },
    });
  });

  it("refuses an API tool when lore-api cannot vouch for the stored session (5xx or no answer from /api/auth/me)", async () => {
    installFailingSecretTool();
    writeSessionFile(API_URL, PAIR_SESSION);
    const api = setupFakeLoreApi();

    api.answer("GET /api/auth/pairings/available", { available: true });
    api.answer("GET /api/auth/me", { error: "boom" }, 500);
    api.answer("POST /api/memory", { results: [] });

    const client = await connectClient("full");
    const on5xx = await callToolText(client, "lore_search_memory", {
      query: "upstream-500",
      repo: "acme/widgets",
      backend: "lore",
    });

    api.drop("GET /api/auth/me");
    const onDrop = await callToolText(client, "lore_search_memory", {
      query: "upstream-down",
      repo: "acme/widgets",
      backend: "lore",
    });

    expect({
      on5xx,
      onDrop,
      memoryRequests: requestsMatching(api.requests, "POST", "/api/memory"),
      legacySent: hasAnyToken(api.requests, [LEGACY_TOKEN]),
    }).toEqual({
      on5xx: SIGN_IN_PROMPT,
      onDrop: SIGN_IN_PROMPT,
      memoryRequests: [],
      legacySent: false,
    });
  });

  it("sends no legacy token from lore-query-trace, a tool registered through registerTool, when pairing is on and no session is held", async () => {
    setupGitConfig({ "lore.ingest-token": LEGACY_GIT_TOKEN });
    installFailingSecretTool();
    const api = setupFakeLoreApi();

    api.answer("GET /api/auth/pairings/available", { available: true });

    const client = await connectClient("full");

    await callToolText(client, "lore-query-trace", {
      spec: "specs/auth/spec.md",
      repo: "acme/widgets",
    });

    expect({
      otherRequests: api.requests.filter(
        (request) => request.path !== "/api/auth/pairings/available",
      ),
      legacySent: hasAnyToken(api.requests, [LEGACY_TOKEN, LEGACY_GIT_TOKEN]),
    }).toEqual({ otherRequests: [], legacySent: false });
  });
});

function setupKeychainSignInHarness(): KeychainHarness {
  const gitConfig = setupGitConfig({
    "lore.ingest-token": LEGACY_GIT_TOKEN,
    "lore.api-url": "http://x",
  });
  const secretTool = installWorkingSecretTool();
  const api = setupFakeLoreApi();
  const claimCalls = registerKeychainPairingRoutes(api);
  const spies = [
    vi.spyOn(console, "log").mockImplementation(() => {}),
    vi.spyOn(console, "warn").mockImplementation(() => {}),
    vi.spyOn(console, "error").mockImplementation(() => {}),
  ];

  return {
    gitConfig,
    secretToolLog: secretTool.logPath,
    api,
    claimCalls,
    spies,
  };
}

function registerKeychainPairingRoutes(api: FakeLoreControls): () => number {
  let count = 0;

  api.answer("GET /api/auth/pairings/available", { available: true });
  api.answer(
    "POST /api/auth/pairings",
    {
      code: "ABCD2345",
      secret: PAIR_SECRET,
      expires_at: FIXED_EXPIRY,
      pair_url: "https://lore.example/auth/pair?code=ABCD2345",
    },
    201,
  );
  api.on("POST /api/auth/pairings/claim", () => {
    count += 1;

    return count === 1 ? { status: 404, body: {} } : claimedAliceReply();
  });
  registerSignedInReaderRoutes(api);

  return () => count;
}

function registerSignedInReaderRoutes(api: FakeLoreControls): void {
  api.answer("GET /api/auth/me", {
    login: "alice",
    name: "Alice",
    avatar_url: "https://a/alice",
    scopes: ["read", "write"],
    started_at: "2026-11-26T10:00:00.000Z",
    expires_at: "2026-11-26T18:00:00.000Z",
  });
  api.answer("POST /api/memory", { results: [] });
  api.answer("GET /api/tasks", { tasks: [], total: 0 });
  api.answer("POST /api/ingest", { ingested: 1, errors: 0 });
}

async function advanceUntilClaimedAndGitUnset(
  gitConfig: string,
): Promise<void> {
  await vi.advanceTimersByTimeAsync(2_100);
  await vi.advanceTimersByTimeAsync(2_100);
  vi.useRealTimers();
  await vi.waitUntil(
    () => readGitConfig(gitConfig, "lore.ingest-token") === null,
  );
}

async function exerciseSignedInToolsAcrossProcesses(
  client: Client,
): Promise<void> {
  await callToolText(client, "lore_search_memory", {
    query: "auth",
    repo: "acme/widgets",
    backend: "lore",
  });
  await callToolText(client, "lore_list_pipeline_tasks", {});
  await callToolText(client, "lore_ingest_files", {
    files: ["README.md"],
    repo: "acme/widgets",
  });
  const nextProcessClient = await connectClient("full");

  await callToolText(nextProcessClient, "lore_search_memory", {
    query: "next-process",
    repo: "acme/widgets",
    backend: "lore",
  });
}

function readKeychainFlowSummary(
  harness: KeychainHarness,
  signedInStatus: string,
) {
  const pairingPosts = requestsMatching(
    harness.api.requests,
    "POST",
    "/api/auth/pairings",
  );

  return {
    claimCalls: harness.claimCalls(),
    pairingPostCount: pairingPosts.length,
    pairingPostBody: pairingPosts[0]?.body,
    pairingPostAuth: pairingPosts[0]?.authorization,
    signedInStatus,
    readerAuths: readerAuthorizations(harness.api.requests),
    sentLegacy: hasAnyToken(harness.api.requests, [
      LEGACY_TOKEN,
      LEGACY_GIT_TOKEN,
    ]),
    gitApiUrlAfter: readGitConfig(harness.gitConfig, "lore.api-url"),
    sessionFileExists: existsSync(join(sandbox.home, ".lore", "session.json")),
  };
}

function readLeakChecks(harness: KeychainHarness) {
  const secretToolCalls = readFileSync(harness.secretToolLog, "utf8");
  const consoleOutput = collectConsoleText(harness.spies);
  const leakedFiles = collectFilesContaining(sandbox.home, [
    PAIR_SESSION,
    PAIR_SECRET,
  ]);
  const leakedGitConfig = readFileSync(harness.gitConfig, "utf8");

  return {
    storedInKeychain: secretToolCalls.includes(
      `ARGS:store --label Lore session service lore-session account ${API_URL}|STDIN:${PAIR_SESSION}`,
    ),
    leaksInConsole: containsAny(consoleOutput, [PAIR_SESSION, PAIR_SECRET]),
    leaksInSessionLog: JSON.stringify(getSessionLog()).includes(PAIR_SESSION),
    leaksInEnv: hasEnvValue(PAIR_SESSION),
    ingestEnvKept: process.env.LORE_INGEST_TOKEN,
    leakedFilesCount: leakedFiles.length,
    leaksInGitConfig: containsAny(leakedGitConfig, [PAIR_SESSION, PAIR_SECRET]),
  };
}

async function startFallbackSignIn() {
  setupGitConfig({ "lore.api-url": "http://x" });
  installFailingSecretTool();
  const sessionPath = writeSessionFile(API_URL, "stale_token", 0o644);
  const api = setupFallbackPairingApi();
  const client = await connectClient("full");
  const fallbackSignIn = await callToolText(client, "lore_sign_in");

  return { requests: api.requests, sessionPath, fallbackSignIn };
}

function setupFallbackPairingApi(): FakeLoreControls {
  const api = setupFakeLoreApi();
  let pairingCounter = 0;

  api.answer("GET /api/auth/pairings/available", { available: true });
  api.answer("GET /api/auth/me", { error: "unauthorized" }, 401);
  api.on("POST /api/auth/pairings", () => {
    pairingCounter += 1;

    return {
      status: 201,
      body: {
        code: `CODE000${pairingCounter}`,
        secret: `secret-${pairingCounter}`,
        expires_at: FIXED_EXPIRY,
        pair_url: null,
      },
    };
  });
  api.on("POST /api/auth/pairings/claim", (request) =>
    replyForClaimSecret(request.body),
  );
  api.answer("POST /api/memory", { results: [] });

  return api;
}

async function queryMemoryAgainstApi(apiUrl: string): Promise<string> {
  vi.stubEnv("LORE_API_URL", apiUrl);
  const otherClient = await connectClient("full");

  return callToolText(otherClient, "lore_search_memory", {
    query: "scoped",
    repo: "acme/widgets",
    backend: "lore",
  });
}

async function exerciseRejectedAndExpiredPairings(
  rejectedClient: Client,
  requests: RecordedRequest[],
) {
  await callToolText(rejectedClient, "lore_sign_in");
  const claimsBefore401 = countClaimRequests(requests);

  await vi.advanceTimersByTimeAsync(2_100);
  await vi.advanceTimersByTimeAsync(2_100);
  const stoppedOn401 = countClaimRequests(requests) - claimsBefore401;
  const stoppedOnExpiry = await pollExpiredPairing(rejectedClient, requests);

  return { stoppedOn401, stoppedOnExpiry };
}

async function pollExpiredPairing(
  rejectedClient: Client,
  requests: RecordedRequest[],
): Promise<number> {
  await callToolText(rejectedClient, "lore_sign_in");
  vi.setSystemTime(new Date("2026-11-26T10:11:00.000Z"));
  await vi.advanceTimersByTimeAsync(2_100);
  const claimsAtExpiry = countClaimRequests(requests);

  await vi.advanceTimersByTimeAsync(4_200);

  return countClaimRequests(requests) - claimsAtExpiry;
}

function replaceSessionWithSymlink(sessionPath: string): string {
  const symlinkTarget = join(createTempDir("lore-sym-"), "target.json");

  writeFileSync(symlinkTarget, "untouched");
  rmSync(sessionPath, { force: true });
  symlinkSync(symlinkTarget, sessionPath);

  return symlinkTarget;
}

function setupGateAndSignOutHarness() {
  setupGitConfig({ "lore.ingest-token": LEGACY_GIT_TOKEN });
  const secretTool = installWorkingSecretTool();
  const api = setupFakeLoreApi();

  api.answer("GET /api/auth/pairings/available", { available: true });
  api.answer("POST /api/auth/logout", { ok: true });

  return { api, secretToolLog: secretTool.logPath };
}

async function callGatedAndLocalTools(client: Client) {
  const memoryReply = await callToolText(client, "lore_search_memory", {
    query: "auth",
    repo: "acme/widgets",
    backend: "lore",
  });
  const tasksReply = await callToolText(client, "lore_list_pipeline_tasks", {});
  const ingestReply = await callToolText(client, "lore_ingest_files", {
    files: ["README.md"],
    repo: "acme/widgets",
  });
  const localChecks = await callLocalOnlyTools(client);

  return { memoryReply, tasksReply, ingestReply, ...localChecks };
}

async function callLocalOnlyTools(client: Client) {
  const updateReply = await callToolText(client, "lore_update", {});
  const listTestsReply = await callToolText(client, "lore_list_tests", {});
  const runTestReply = await callToolText(client, "lore_run_test", {
    selector: "a.test.ts",
  });

  return {
    updateHasPrompt: updateReply.includes(SIGN_IN_PROMPT),
    listTestsHasPrompt: listTestsReply.includes(SIGN_IN_PROMPT),
    runTestHasPrompt: runTestReply.includes(SIGN_IN_PROMPT),
  };
}

function summarizeProbeOnlyRequests(requests: RecordedRequest[]) {
  const availableCalls = requests.filter(
    (request) => request.path === "/api/auth/pairings/available",
  );
  const toolApiCalls = requests.filter(
    (request) => request.path !== "/api/auth/pairings/available",
  );

  return {
    availableCount: availableCalls.length,
    availableAuth: availableCalls[0]?.authorization ?? null,
    toolApiCalls,
  };
}

function storeSessionInSecretTool(apiUrl: string, token: string): void {
  execFileSync(
    "secret-tool",
    [
      "store",
      "--label",
      "Lore session",
      "service",
      "lore-session",
      "account",
      apiUrl,
    ],
    { input: token },
  );
}

async function exerciseSignOutWhenLogoutDrops(
  api: FakeLoreControls,
): Promise<string> {
  api.drop("POST /api/auth/logout");
  writeSessionFile(API_URL, PAIR_SESSION);
  installFailingSecretTool();
  const failingLogoutClient = await connectClient("full");

  return callToolText(failingLogoutClient, "lore_sign_out");
}

async function exerciseFlakyProbeRecovery(
  api: FakeLoreControls,
): Promise<string> {
  api.drop("GET /api/auth/pairings/available");
  const flakyClient = await connectClient("full");

  await callToolText(flakyClient, "lore_search_memory", {
    query: "drop-1",
    repo: "acme/widgets",
    backend: "lore",
  });
  api.answer("GET /api/auth/pairings/available", { available: true });

  return callToolText(flakyClient, "lore_search_memory", {
    query: "drop-2",
    repo: "acme/widgets",
    backend: "lore",
  });
}

async function exerciseAgentModeClient() {
  const agentClient = await connectClient("agent");
  const agentTools = (await agentClient.listTools()).tools.map(
    (tool) => tool.name,
  );

  await callToolText(agentClient, "lore_search_memory", {
    query: "agent",
    repo: "acme/widgets",
    backend: "lore",
  });

  return {
    agentHasSignIn: agentTools.includes("lore_sign_in"),
    agentHasSignOut: agentTools.includes("lore_sign_out"),
    agentInstructionsHasSignIn: (agentClient.getInstructions() ?? "").includes(
      "lore_sign_in",
    ),
  };
}

async function exerciseOfflineWrite(requests: RecordedRequest[]) {
  vi.stubEnv("LORE_API_URL", "");
  const offlineClient = await connectClient("full");
  const requestsBeforeOffline = requests.length;
  const writeReply = await callToolText(offlineClient, "lore_write_memory", {
    key: "offline/note",
    value: "saved locally",
    repo: "acme/widgets",
  });

  return {
    offlineHttpCalls: requests.length - requestsBeforeOffline,
    offlineWriteKey: (JSON.parse(writeReply) as { key?: string }).key,
  };
}

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));

  tempDirs.push(dir);

  return dir;
}

function cleanupTempDirs(): void {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();

    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

function resetSandboxHome(): void {
  rmSync(join(sandbox.home, ".lore"), { recursive: true, force: true });
  rmSync(join(sandbox.home, ".claude"), { recursive: true, force: true });
  rmSync(join(sandbox.home, ".claude.json"), { force: true });
  mkdirSync(join(sandbox.home, ".lore"), { recursive: true });
}

function setupFakeLoreApi(): FakeLoreControls {
  const handlers = new Map<string, (request: RecordedRequest) => FakeReply>();
  const requests: RecordedRequest[] = [];

  vi.stubGlobal(
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const { url, recorded } = toRecordedRequest(input, init);

      requests.push(recorded);

      return buildFetchReply(resolveFakeReply(handlers, url, recorded));
    },
  );

  return {
    requests,
    on: (key, handler) => {
      handlers.set(key, handler);
    },
    answer: (key, body, status = 200) => {
      handlers.set(key, () => ({ status, body }));
    },
    drop: (key) => {
      handlers.set(key, () => ({ drop: true }));
    },
  };
}

function toRecordedRequest(
  input: string | URL | Request,
  init: RequestInit | undefined,
): { url: URL; recorded: RecordedRequest } {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  const method = (init?.method ?? "GET").toUpperCase();
  const recorded: RecordedRequest = {
    method,
    path: `${url.pathname}${url.search}`,
    authorization: readAuthHeader(init?.headers),
    body: parseRequestBody(init?.body),
  };

  return { url, recorded };
}

function resolveFakeReply(
  handlers: Map<string, (request: RecordedRequest) => FakeReply>,
  url: URL,
  recorded: RecordedRequest,
): FakeReply {
  const handler =
    handlers.get(`${recorded.method} ${recorded.path}`) ??
    handlers.get(`${recorded.method} ${url.pathname}`);

  return handler ? handler(recorded) : { status: 404, body: {} };
}

function readAuthHeader(headers: HeadersInit | undefined): string | null {
  if (!headers) {
    return null;
  }

  if (headers instanceof Headers) {
    return headers.get("authorization");
  }

  const headerRows = Array.isArray(headers) ? headers : Object.entries(headers);
  const found = headerRows.find(
    ([headerName]) => headerName.toLowerCase() === "authorization",
  );

  return found?.[1] ?? null;
}

function parseRequestBody(rawBody: BodyInit | null | undefined): unknown {
  if (typeof rawBody !== "string") {
    return null;
  }

  try {
    return JSON.parse(rawBody);
  } catch {
    return rawBody;
  }
}

function buildFetchReply(reply: FakeReply) {
  enforceTrue(!("drop" in reply), Error, "connect ECONNREFUSED");

  const bodyText = reply.body === undefined ? "" : JSON.stringify(reply.body);

  return {
    ok: reply.status < 400,
    status: reply.status,
    statusText: reply.status === 404 ? "Not Found" : "Error",
    json: async () => reply.body ?? {},
    text: async () => bodyText,
  };
}

function setupGitConfig(entries: Record<string, string>): string {
  const dir = createTempDir("lore-gitcfg-");
  const configPath = join(dir, "gitconfig");

  writeFileSync(configPath, "");

  for (const [key, configValue] of Object.entries(entries)) {
    execFileSync("git", ["config", "--file", configPath, key, configValue]);
  }

  vi.stubEnv("GIT_CONFIG_GLOBAL", configPath);

  return configPath;
}

function readGitConfig(configPath: string, key: string): string | null {
  try {
    return execFileSync("git", ["config", "--file", configPath, "--get", key], {
      encoding: "utf8",
    }).trim();
  } catch {
    return null;
  }
}

function installWorkingSecretTool(): {
  logPath: string;
  storeDir: string;
} {
  const binDir = createTempDir("lore-bin-");
  const storeDir = createTempDir("lore-secret-store-");
  const logPath = join(storeDir, "calls.log");

  writeFileSync(logPath, "");
  writeSecretToolScript(binDir, workingSecretToolScript(storeDir, logPath));

  return { logPath, storeDir };
}

function installFailingSecretTool(): void {
  const binDir = createTempDir("lore-bin-");

  writeSecretToolScript(
    binDir,
    ["#!/bin/sh", "exit 1", ""].join(String.fromCharCode(10)),
  );
}

function writeSecretToolScript(binDir: string, script: string): void {
  const scriptPath = join(binDir, "secret-tool");

  writeFileSync(scriptPath, script, { mode: 0o755 });
  chmodSync(scriptPath, 0o755);
  vi.stubEnv("PATH", `${binDir}:${process.env.PATH ?? ""}`);
}

function workingSecretToolScript(storeDir: string, logPath: string): string {
  return `#!/bin/sh
all_args="$*"
cmd="$1"
shift
account=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "account" ]; then
    account="$arg"
  fi
  prev="$arg"
done
key=$(printf '%s' "$account" | tr '/:' '__')
target="${storeDir}/$key"
if [ "$cmd" = "store" ]; then
  secret=$(cat)
  printf 'ARGS:%s|STDIN:%s
' "$all_args" "$secret" >> "${logPath}"
  printf '%s' "$secret" > "$target"
  exit 0
fi
if [ "$cmd" = "lookup" ]; then
  printf 'ARGS:%s|STDIN:
' "$all_args" >> "${logPath}"
  if [ -f "$target" ]; then
    cat "$target"
    exit 0
  fi
  exit 1
fi
if [ "$cmd" = "clear" ]; then
  printf 'ARGS:%s|STDIN:
' "$all_args" >> "${logPath}"
  rm -f "$target"
  exit 0
fi
exit 1
`;
}

async function connectClient(serverMode: ServerMode = "full") {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "1.0.0" });

  await buildMcpServer({ serverMode }).connect(serverSide);
  await client.connect(clientSide);

  return client;
}

async function callToolText(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<string> {
  const reply = await client.callTool({ name, arguments: args });
  const content = reply.content as Array<{ type: string; text?: string }>;

  return content.map((block) => block.text ?? "").join(String.fromCharCode(10));
}

function collectFilesContaining(dir: string, needles: string[]): string[] {
  const hits: string[] = [];

  for (const dirent of readdirSync(dir, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!dirent.isFile()) {
      continue;
    }

    const fullPath = join(dirent.parentPath, dirent.name);
    const content = readFileSync(fullPath, "utf8");

    if (containsAny(content, needles)) {
      hits.push(fullPath);
    }
  }

  return hits;
}

function stubBaseEnv(apiUrl = API_URL): void {
  vi.stubEnv("LORE_API_URL", apiUrl);
  vi.stubEnv("LORE_INGEST_TOKEN", LEGACY_TOKEN);
  vi.stubEnv("LORE_CACHE_ENABLED", "false");
  vi.stubEnv("LORE_CACHE_DIR", join(sandbox.home, ".lore", "cache"));
}

function writeSessionFile(apiUrl: string, token: string, mode = 0o600): string {
  const filePath = join(sandbox.home, ".lore", "session.json");

  mkdirSync(join(sandbox.home, ".lore"), { recursive: true });
  writeFileSync(
    filePath,
    JSON.stringify({ sessions: { [apiUrl]: { token } } }),
    { mode },
  );
  chmodSync(filePath, mode);

  return filePath;
}

function requestsMatching(
  requests: RecordedRequest[],
  method: string,
  path: string,
): RecordedRequest[] {
  return requests.filter(
    (request) => request.method === method && request.path === path,
  );
}

function readerAuthorizations(
  requests: RecordedRequest[],
): Array<string | null> {
  const prefixes = ["/api/memory", "/api/tasks", "/api/ingest"];

  return requests
    .filter((request) =>
      prefixes.some((prefix) => request.path.startsWith(prefix)),
    )
    .map((request) => request.authorization);
}

function hasAnyToken(requests: RecordedRequest[], tokens: string[]): boolean {
  return requests.some((request) =>
    containsAny(request.authorization ?? "", tokens),
  );
}

function collectConsoleText(
  spies: Array<{ mock: { calls: unknown[][] } }>,
): string {
  return spies
    .flatMap((spy) => spy.mock.calls)
    .flat()
    .join(String.fromCharCode(10));
}

function containsAny(text: string, needles: string[]): boolean {
  return needles.some((needle) => text.includes(needle));
}

function hasEnvValue(needle: string): boolean {
  return Object.values(process.env).some((envValue) =>
    String(envValue).includes(needle),
  );
}

function replyForClaimSecret(body: unknown): FakeReply {
  const secret = (body as { secret?: string } | null)?.secret;

  if (secret === "secret-1") {
    return claimedAliceReply();
  }

  if (secret === "secret-2") {
    return { status: 401, body: {} };
  }

  return { status: 404, body: {} };
}

function claimedAliceReply(): FakeReply {
  return {
    status: 200,
    body: {
      token: PAIR_SESSION,
      expires_at: "2026-11-26T18:00:00.000Z",
      user: {
        login: "alice",
        name: "Alice",
        avatar_url: "https://a/alice",
      },
    },
  };
}

function countClaimRequests(requests: RecordedRequest[]): number {
  return requests.filter((request) => request.path.includes("/claim")).length;
}
