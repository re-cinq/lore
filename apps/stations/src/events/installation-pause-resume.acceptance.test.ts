import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import pg from "pg";
import {
  getPool,
  initPool,
  resetPool,
} from "@re-cinq/lore-shared/db/pg-pool.js";
import {
  useMirrorOwner,
  useRunStarts,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import { PgRunStartStore } from "@re-cinq/lore-shared/floor/run-starts-pg.js";
import type { GithubInstallation } from "@re-cinq/lore-shared/models/github-installation.js";
import { mapGitHubEvent } from "@re-cinq/lore-shared/project/events/github-map.js";
import { buildStationHandlers } from "./handlers.js";
import { runAutoMergeTick } from "../work/auto-merge-tick/run.js";
import { runLoopTick } from "../work/loop-tick/run.js";
import { runReconcileRepos } from "../work/reconcile-repos/run.js";
import { runReleaseTick } from "../work/release-tick/run.js";
import { runSpecUpkeepTick } from "../work/spec-upkeep-tick/run.js";
import { runWebhookEnsureTick } from "../work/webhook-ensure-tick/run.js";

const FLOOR_URL = "http://floor.test";
const FLOOR_TOKEN = "floor-service-token";
const ORIGINAL_ENV = vi.hoisted(() => ({ ...process.env }));
const ORIGINAL_FETCH = globalThis.fetch;

const RSA_PRIVATE_KEY = vi.hoisted(async () => {
  const { generateKeyPairSync } = await import("node:crypto");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

  return privateKey.export({ type: "pkcs8", format: "pem" }).toString();
});

const ACTIVE_REPO = "active-org/app";
const SUSPENDED_REPO = "suspended-org/svc";
const UNINSTALLED_REPO = "uninstalled-org/lib";
const FIXED_AT = new Date("2026-11-20T10:00:00.000Z");

interface RepoFixture {
  id: string;
  fullName: string;
  githubId: string;
  settings: Record<string, unknown>;
}

interface FloorStartCall {
  line: string;
  repo: string;
}

interface HarnessState {
  installations: Map<string, GithubInstallation>;
  repos: RepoFixture[];
  floorStarts: FloorStartCall[];
  githubReposCalled: string[];
  loreApiCalls: string[];
  taskSeq: number;
}

const ENABLED_SETTINGS: Record<string, unknown> = {
  auto_review: true,
  review_below_write: true,
  implementation_loop: { enabled: true, max_parallel: 2 },
  auto_merge: { enabled: true },
  release: {
    enabled: true,
    days: [0, 1, 2, 3, 4, 5, 6],
    time: "00:00",
    timezone: "UTC",
  },
  spec_upkeep: { enabled: true },
};

describe("Installation-state pause and auto-resume across ticks, sweeps, and run starts (FR-584)", () => {
  let loreApiServer: Server | undefined;

  beforeEach(() => {
    loreApiServer = undefined;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    useRunStarts(null);
    useMirrorOwner(null);
    resetPool();
    globalThis.fetch = ORIGINAL_FETCH;
    process.env = { ...ORIGINAL_ENV };

    if (loreApiServer) {
      await closeServer(loreApiServer);
      loreApiServer = undefined;
    }
  });

  afterAll(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#FR-584",
  })(
    "skips suspended and uninstalled organizations across scheduled ticks and sweeps while continuing active organizations",
    async () => {
      const state = buildPausedState();

      loreApiServer = await bootHarness(state);

      await runAllTicksAndSweeps();

      expect({
        floorStartRepos: uniqueRepos(state.floorStarts.map((s) => s.repo)),
        floorStartLines: uniqueSorted(state.floorStarts.map((s) => s.line)),
        loreApiCalls: state.loreApiCalls,
        githubReposCalled: uniqueRepos(state.githubReposCalled),
      }).toEqual({
        floorStartRepos: [ACTIVE_REPO],
        floorStartLines: [
          "auto-merge",
          "implementation-loop",
          "release",
          "spec-upkeep",
        ],
        loreApiCalls: [
          `/api/repos/${ACTIVE_REPO}/webhook/ensure`,
          `/api/repos/${ACTIVE_REPO}/reconcile`,
        ],
        githubReposCalled: [ACTIVE_REPO],
      });
    },
    30_000,
  );

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#FR-584",
  })(
    "pauses event-driven floor run starts for suspended or uninstalled organizations",
    async () => {
      const state = buildPausedState();

      loreApiServer = await bootHarness(state);
      const handlers = buildStationHandlers();

      for (const repo of [ACTIVE_REPO, SUSPENDED_REPO, UNINSTALLED_REPO]) {
        await handlers.get("loop.ticket.start")!({ repo, issue_number: 5 });
        await handlers.get("github.pull_request.opened")!(
          pullOpenedParams(repo, 6),
        );
      }

      expect({
        floorStarts: state.floorStarts,
        githubReposCalled: uniqueRepos(state.githubReposCalled),
      }).toEqual({
        floorStarts: [
          { line: "implementation-loop", repo: ACTIVE_REPO },
          { line: "code-review", repo: ACTIVE_REPO },
        ],
        githubReposCalled: [ACTIVE_REPO],
      });
    },
    30_000,
  );

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#FR-584",
  })(
    "resumes ticks, sweeps, and event-driven run starts automatically when an installation is unsuspended or reinstalled",
    async () => {
      const state = buildPausedState();

      loreApiServer = await bootHarness(state);
      const startTicket = buildStationHandlers().get("loop.ticket.start")!;

      await runResumeCycle(startTicket, 5);
      const duringPause = snapshotAndClear(state);

      unsuspendInstallation(state, "suspended-org");
      reinstallOrganization(state, "uninstalled-org", "83333333");

      await runResumeCycle(startTicket, 7);

      expect({
        duringPauseFloor: duringPause.floorRepos,
        duringPauseApi: duringPause.apiCalls,
        afterResumeFloorRepos: uniqueRepos(
          state.floorStarts.map((s) => s.repo),
        ),
        afterResumeApi: state.loreApiCalls,
      }).toEqual({
        duringPauseFloor: [ACTIVE_REPO],
        duringPauseApi: [`/api/repos/${ACTIVE_REPO}/webhook/ensure`],
        afterResumeFloorRepos: [ACTIVE_REPO, SUSPENDED_REPO, UNINSTALLED_REPO],
        afterResumeApi: [
          `/api/repos/${ACTIVE_REPO}/webhook/ensure`,
          `/api/repos/${SUSPENDED_REPO}/webhook/ensure`,
          `/api/repos/${UNINSTALLED_REPO}/webhook/ensure`,
        ],
      });
    },
    30_000,
  );
});

function snapshotAndClear(state: HarnessState) {
  const floorRepos = uniqueRepos(state.floorStarts.map((s) => s.repo));
  const apiCalls = [...state.loreApiCalls];

  state.floorStarts.length = 0;
  state.loreApiCalls.length = 0;

  return { floorRepos, apiCalls };
}

async function runAllTicksAndSweeps(): Promise<void> {
  await runLoopTick({});
  await runAutoMergeTick();
  await runReleaseTick();
  await runSpecUpkeepTick({});
  await runWebhookEnsureTick();
  await runReconcileRepos();
}

async function runResumeCycle(
  startTicket: (params: Record<string, unknown>) => Promise<void>,
  issueNumber: number,
): Promise<void> {
  await runWebhookEnsureTick();
  await runAutoMergeTick();
  await runLoopTick({});
  await startTicket({ repo: SUSPENDED_REPO, issue_number: issueNumber });
  await startTicket({ repo: UNINSTALLED_REPO, issue_number: issueNumber });
}

function buildPausedState(): HarnessState {
  const installations = new Map<string, GithubInstallation>();

  installations.set("active-org", {
    installationId: "81111111",
    accountLogin: "active-org",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
    installedAt: FIXED_AT,
    updatedAt: FIXED_AT,
  });
  installations.set("suspended-org", {
    installationId: "82222222",
    accountLogin: "suspended-org",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: FIXED_AT,
    installedAt: FIXED_AT,
    updatedAt: FIXED_AT,
  });

  return {
    installations,
    repos: [
      {
        id: "repo-active",
        fullName: ACTIVE_REPO,
        githubId: "1001",
        settings: ENABLED_SETTINGS,
      },
      {
        id: "repo-suspended",
        fullName: SUSPENDED_REPO,
        githubId: "1002",
        settings: ENABLED_SETTINGS,
      },
      {
        id: "repo-uninstalled",
        fullName: UNINSTALLED_REPO,
        githubId: "1003",
        settings: ENABLED_SETTINGS,
      },
    ],
    floorStarts: [],
    githubReposCalled: [],
    loreApiCalls: [],
    taskSeq: 0,
  };
}

async function bootHarness(state: HarnessState): Promise<Server> {
  const apiServer = await startLoreApiServer(state);
  const { port } = apiServer.address() as AddressInfo;

  configureEnv(`http://127.0.0.1:${port}`, await RSA_PRIVATE_KEY);
  initPool();
  useMirrorOwner(async () => null);
  useRunStarts(new PgRunStartStore(getPool()));
  stubPoolQuery(state);
  stubGlobalFetch(state);

  return apiServer;
}

function configureEnv(loreApiUrl: string, privateKey: string): void {
  process.env.LORE_DB_HOST = "127.0.0.1";
  process.env.LORE_DB_PORT = "5432";
  process.env.LORE_DB_NAME = "lore";
  process.env.LORE_DB_USER = "lore";
  process.env.LORE_DB_PASSWORD = "lore";
  process.env.FLOOR_API_URL = FLOOR_URL;
  process.env.FLOOR_SERVICE_TOKEN = FLOOR_TOKEN;
  process.env.LORE_API_URL = loreApiUrl;
  process.env.LORE_STATION_TOKEN = "station-token";
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = privateKey;
  process.env.GITHUB_APP_INSTALLATION_ID = "99999999";
  process.env.GITHUB_ORG = "active-org";
  process.env.GITHUB_ORGS = "active-org,suspended-org,uninstalled-org";
}

function unsuspendInstallation(state: HarnessState, login: string): void {
  const existing = state.installations.get(login);

  if (!existing) {
    return;
  }
  state.installations.set(login, { ...existing, suspendedAt: null });
}

function reinstallOrganization(
  state: HarnessState,
  login: string,
  installationId: string,
): void {
  state.installations.set(login, {
    installationId,
    accountLogin: login,
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
    installedAt: FIXED_AT,
    updatedAt: FIXED_AT,
  });
}

function stubPoolQuery(state: HarnessState): void {
  vi.spyOn(pg.Pool.prototype, "query").mockImplementation((...args) => {
    const query = typeof args[0] === "string" ? args[0] : "";
    const params = Array.isArray(args[1]) ? (args[1] as unknown[]) : [];

    return Promise.resolve(routeSql(state, query, params)) as never;
  });
}

function routeSql(
  state: HarnessState,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>>; rowCount: number } {
  if (sql.includes("FROM lore.github_installations")) {
    return queryInstallations(state, sql, params);
  }

  if (sql.includes("FROM lore.repos")) {
    return queryRepos(state, sql, params);
  }

  if (sql.includes("INSERT INTO pipeline.tasks")) {
    state.taskSeq += 1;
    const taskId = `task-${state.taskSeq}`;

    return {
      rows: [{ id: taskId, task_id: taskId, status: "pending" }],
      rowCount: 1,
    };
  }

  if (sql.includes("UPDATE pipeline.tasks")) {
    return { rows: [{ id: params[0] ?? "task-1" }], rowCount: 1 };
  }

  return { rows: [], rowCount: 0 };
}

function queryInstallations(
  state: HarnessState,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>>; rowCount: number } {
  const allRows = [...state.installations.values()];

  if (sql.includes("lower(account_login) = lower($1)")) {
    const target = String(params[0] ?? "").toLowerCase();
    const matched = allRows.filter(
      (entry) => entry.accountLogin.toLowerCase() === target,
    );

    return { rows: matched.map(installationRow), rowCount: matched.length };
  }

  return { rows: allRows.map(installationRow), rowCount: allRows.length };
}

function installationRow(entry: GithubInstallation): Record<string, unknown> {
  return {
    installation_id: entry.installationId,
    account_login: entry.accountLogin,
    account_type: entry.accountType,
    repository_selection: entry.repositorySelection,
    suspended_at: entry.suspendedAt,
    installed_at: entry.installedAt,
    updated_at: entry.updatedAt,
  };
}

function queryRepos(
  state: HarnessState,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>>; rowCount: number } {
  if (sql.includes("lower(settings->>'public_mirror')")) {
    return { rows: [], rowCount: 0 };
  }
  const candidates = sql.includes("lore.github_installations")
    ? activeInstallationRepos(state)
    : state.repos;

  if (sql.includes("WHERE full_name = $1")) {
    const target = String(params[0] ?? "").toLowerCase();
    const matched = candidates.filter(
      (repo) => repo.fullName.toLowerCase() === target,
    );

    return { rows: matched.map(repoRow), rowCount: matched.length };
  }

  return { rows: candidates.map(repoRow), rowCount: candidates.length };
}

function activeInstallationRepos(state: HarnessState): RepoFixture[] {
  return state.repos.filter((repo) => {
    const owner = repo.fullName.split("/")[0]?.toLowerCase() ?? "";
    const installation = state.installations.get(owner);

    return installation !== undefined && installation.suspendedAt === null;
  });
}

function repoRow(repo: RepoFixture): Record<string, unknown> {
  return {
    id: repo.id,
    full_name: repo.fullName,
    github_id: repo.githubId,
    settings: repo.settings,
    last_ingested_at: null,
  };
}

function stubGlobalFetch(state: HarnessState): void {
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = requestMethod(input, init);
    const bodyText = await readBody(input, init);

    if (url.origin === FLOOR_URL) {
      return handleFloorFetch(state, url, method, bodyText);
    }

    if (url.hostname === "api.github.com") {
      return handleGithubFetch(state, url, method);
    }

    return new Response("not found", { status: 404 });
  };
}

function requestMethod(
  input: string | URL | Request,
  init: RequestInit | undefined,
): string {
  const raw = init?.method ?? (input instanceof Request ? input.method : "GET");

  return raw.toUpperCase();
}

function handleFloorFetch(
  state: HarnessState,
  url: URL,
  method: string,
  bodyText: string,
): Response {
  if (method === "POST" && url.pathname === "/blobs") {
    return jsonResponse(201, { hash: `sha256-${"a".repeat(64)}` });
  }

  if (method === "GET" && url.pathname.startsWith("/assembly-runs")) {
    return jsonResponse(200, { items: [], nextCursor: null });
  }

  return startFloorRunResponse(state, url.pathname, method, bodyText);
}

function startFloorRunResponse(
  state: HarnessState,
  pathname: string,
  method: string,
  bodyText: string,
): Response {
  const startMatch = /^\/assembly-lines\/([^/]+)\/start$/.exec(pathname);

  if (method !== "POST" || !startMatch) {
    return jsonResponse(404, { error: "not found" });
  }
  state.floorStarts.push({
    line: startMatch[1],
    repo: extractRepoFromStart(parseJson(bodyText)),
  });

  return jsonResponse(201, {
    run: { id: `run-${state.floorStarts.length}` },
    joined: false,
  });
}

function extractRepoFromStart(payload: Record<string, unknown>): string {
  const rawStart = payload.startItems ?? payload.start_items ?? {};
  const startItems = rawStart as Record<
    string,
    { ref?: string; value?: string }
  >;
  const keys = ["release_repo", "repo", "pr_url", "issue_url"];
  const hit = keys.map((k) => startItemRef(startItems[k])).find(Boolean);

  return repoFromRef(hit ?? stringRepo(payload.repo));
}

function startItemRef(
  startItem: { ref?: string; value?: string } | undefined,
): string {
  if (!startItem) {
    return "";
  }

  return startItem.value ?? startItem.ref ?? "";
}

function stringRepo(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function repoFromRef(ref: string): string {
  const withoutHost = ref
    .replace(/^https?:\/\//, "")
    .replace(/^github\.com\//, "");

  return withoutHost.split("@")[0].split("/").slice(0, 2).join("/");
}

function handleGithubFetch(
  state: HarnessState,
  url: URL,
  method: string,
): Response {
  const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
    url.pathname,
  );

  if (method === "POST" && tokenMatch) {
    return githubJson(url, 201, { token: `ghs_inst_${tokenMatch[1]}` });
  }

  if (url.pathname === "/graphql" && method === "POST") {
    return githubJson(url, 200, {
      data: { repository: { pullRequest: { reviewThreads: { nodes: [] } } } },
    });
  }

  return handleGithubRepoRequest(state, url, method);
}

function handleGithubRepoRequest(
  state: HarnessState,
  url: URL,
  method: string,
): Response {
  const repoMatch = /^\/repos\/([^/]+\/[^/]+)(?:\/(.*))?$/.exec(
    decodeURIComponent(url.pathname),
  );

  if (!repoMatch) {
    return githubJson(url, 404, { message: "not found" });
  }
  const repo = repoMatch[1];

  state.githubReposCalled.push(repo);

  return dispatchGithubRepoRoute(url, repo, repoMatch[2] ?? "", method);
}

function dispatchGithubRepoRoute(
  url: URL,
  repo: string,
  rest: string,
  method: string,
): Response {
  const routes: Array<
    [string, RegExp, (match: RegExpExecArray) => unknown, number?]
  > = [
    ["GET", /^$/, () => repoMetadata(repo)],
    [
      "GET",
      /^git\/ref\/heads\/main$/,
      () => ({ object: { sha: "main-sha-1" } }),
    ],
    ["POST", /^git\/refs$/, () => ({ ref: "refs/heads/lore/issue-5" }), 201],
    [
      "GET",
      /^issues$/,
      () => [1, 5, 7].map((n) => githubIssuePayload(repo, n)),
    ],
    ["GET", /^issues\/(\d+)$/, (m) => githubIssuePayload(repo, Number(m[1]))],
    ["GET", /^issues\/\d+\/events$/, () => []],
    ["POST", /^issues\/\d+\/comments$/, () => ({ id: 501 }), 201],
    ["GET", /^pulls$/, () => [githubPullPayload(repo, 2)]],
    ["GET", /^pulls\/(\d+)$/, (m) => githubPullPayload(repo, Number(m[1]))],
    ["GET", /^pulls\/\d+\/(commits|reviews|comments|files)$/, () => []],
    ["GET", /^commits\/head-sha-2\/check-runs$/, () => approvedCheckRuns()],
    [
      "GET",
      /^commits\/[^/]+\/check-runs$/,
      () => ({ total_count: 0, check_runs: [] }),
    ],
    ["GET", /^commits\/[^/]+\/status$/, () => ({ statuses: [] })],
  ];

  for (const [routeMethod, pattern, bodyFn, status] of routes) {
    const match = routeMethod === method ? pattern.exec(rest) : null;

    if (match) {
      return githubJson(url, status ?? 200, bodyFn(match));
    }
  }

  return githubJson(url, 404, { message: "not found" });
}

function repoMetadata(repo: string) {
  return {
    id: 1,
    name: repo.split("/")[1],
    full_name: repo,
    default_branch: "main",
    owner: { id: 1, login: repo.split("/")[0] },
  };
}

function approvedCheckRuns() {
  return {
    total_count: 1,
    check_runs: [
      {
        id: 101,
        name: "lore/code-review",
        status: "completed",
        conclusion: "success",
        output: { title: "Approved", summary: "Review passed" },
      },
    ],
  };
}

function githubIssuePayload(repo: string, number: number) {
  return {
    number,
    title: `Ticket ${number}`,
    state: "open",
    labels: [{ name: "priority:high" }],
    html_url: `https://github.com/${repo}/issues/${number}`,
    created_at: "2026-11-20T09:00:00.000Z",
    body: "Implement task",
  };
}

function githubPullPayload(repo: string, number: number) {
  return {
    number,
    title: `PR ${number}`,
    head: {
      ref: `feat/pr-${number}`,
      sha: "head-sha-2",
      repo: { full_name: repo },
    },
    base: { ref: "main" },
    state: "open",
    html_url: `https://github.com/${repo}/pull/${number}`,
    labels: [],
    user: { login: "alice", id: 10 },
    draft: false,
    auto_merge: null,
  };
}

function pullOpenedParams(
  repo: string,
  prNumber: number,
): Record<string, unknown> {
  const [owner, name] = repo.split("/");
  const mapped = mapGitHubEvent(
    "pull_request",
    {
      action: "opened",
      repository: { full_name: repo, owner: { login: owner }, name },
      pull_request: {
        number: prNumber,
        title: `PR ${prNumber}`,
        head: { ref: "feat/review", sha: "sha-pr" },
        user: { login: "alice", id: 10 },
        draft: false,
      },
      sender: { id: 10 },
    },
    "deliv-1",
  );

  return mapped[0]?.params ?? { repo, pr_number: prNumber };
}

function startLoreApiServer(state: HarnessState): Promise<Server> {
  return new Promise((resolve) => {
    const server = createServer((req, res) =>
      serveLoreApiRequest(state, req, res),
    );

    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function serveLoreApiRequest(
  state: HarnessState,
  req: IncomingMessage,
  res: ServerResponse,
): void {
  const path = req.url ?? "";

  state.loreApiCalls.push(path);
  res.setHeader("content-type", "application/json");

  if (path.endsWith("/webhook/ensure")) {
    res.end(JSON.stringify({ state: "configured", hookId: 77 }));

    return;
  }

  if (path.endsWith("/reconcile")) {
    res.end(
      JSON.stringify({
        webhook: "unchanged",
        ci_auth: "unchanged",
        errors: [],
      }),
    );

    return;
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: "not found" }));
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

async function readBody(
  input: string | URL | Request,
  init: RequestInit | undefined,
): Promise<string> {
  if (typeof init?.body === "string") {
    return init.body;
  }

  return input instanceof Request ? await input.clone().text() : "";
}

function parseJson(raw: string): Record<string, unknown> {
  if (!raw) {
    return {};
  }

  return JSON.parse(raw) as Record<string, unknown>;
}

function uniqueRepos(repos: readonly string[]): string[] {
  return [...new Set(repos)];
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function githubJson(url: URL, status: number, body: unknown): Response {
  const response = jsonResponse(status, body);

  Object.defineProperty(response, "url", { value: url.toString() });

  return response;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
