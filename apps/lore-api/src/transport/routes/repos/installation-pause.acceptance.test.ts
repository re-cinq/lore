import { createHash } from "node:crypto";
import { upgradedStations } from "../../../work/repo/stations-ready.fixtures.js";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { GithubInstallation } from "@re-cinq/lore-shared/models/github-installation.js";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const ENV_SNAPSHOT = vi.hoisted(() => ({ ...process.env }));

const RSA_PRIVATE_KEY = vi.hoisted(async () => {
  const { generateKeyPairSync } = await import("node:crypto");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  process.env.LORE_INGEST_TOKEN = "test-ingest-token";
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = pem;
  process.env.GITHUB_APP_INSTALLATION_ID = "99999999";

  return pem;
});

import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import {
  useMirrorOwner,
  useRunStarts,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import { PgRunStartStore } from "@re-cinq/lore-shared/floor/run-starts-pg.js";
import { buildServer } from "../../../app/build-server.js";

const ACTIVE_ORG = "active-org";
const SUSPENDED_ORG = "suspended-org";
const UNINSTALLED_ORG = "uninstalled-org";
const SUSPENDED_REPO = `${SUSPENDED_ORG}/svc`;
const UNINSTALLED_REPO = `${UNINSTALLED_ORG}/lib`;
const FIXED_AT = new Date("2026-11-20T10:00:00.000Z");
const FIXED_ISO = "2026-11-20T10:00:00.000Z";
const REFUSED_STATUSES = [403, 409];

interface RepoState {
  id: string;
  owner: string;
  name: string;
  fullName: string;
  githubId: string;
  ownerId: string;
  defaultBranch: string;
  onboarded: boolean;
  settings: Record<string, unknown>;
}

interface HarnessState {
  installations: Map<string, GithubInstallation>;
  repos: RepoState[];
  tasksCreated: string[];
  eventsWritten: string[];
  floorStarts: string[];
  githubCalls: string[];
}

describe("lore-api onboarding, manual run starts, and read-only knowledge under installation pause (FR-584)", () => {
  afterEach(() => {
    useRunStarts(null);
    useMirrorOwner(null);
    setPool(null as never);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    process.env = { ...ENV_SNAPSHOT };
  });

  afterAll(() => {
    process.env = { ...ENV_SNAPSHOT };
  });

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#FR-584",
  })(
    "refuses onboarding for a suspended or uninstalled organization and allows it once unsuspended or reinstalled",
    async () => {
      await configureApiEnv();
      const state = buildState([]);
      const server = await bootApiServer(state);

      const paused = await runPausedOnboards(server, state);

      unsuspendOrg(state, SUSPENDED_ORG);
      reinstallOrg(state, UNINSTALLED_ORG, "83333333");

      const resumedSuspended = await postOnboard(server, SUSPENDED_REPO);
      const resumedUninstalled = await postOnboard(server, UNINSTALLED_REPO);

      expect({
        ...paused,
        resumedStatuses: [
          resumedSuspended.statusCode,
          resumedUninstalled.statusCode,
        ],
      }).toEqual({
        suspendedRefused: true,
        uninstalledRefused: true,
        reposAfterRefusal: [],
        tasksAfterRefusal: [],
        resumedStatuses: [200, 200],
      });
    },
    30_000,
  );

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#FR-584",
  })(
    "refuses manual run starts for repositories of suspended or uninstalled organizations while allowing them once resumed",
    async () => {
      await configureApiEnv();
      const state = buildState([
        seedOnboardedRepo(SUSPENDED_REPO, "2001"),
        seedOnboardedRepo(UNINSTALLED_REPO, "2002"),
      ]);
      const server = await bootApiServer(state);
      const paused = await runPausedManualStarts(server, state);

      unsuspendOrg(state, SUSPENDED_ORG);
      reinstallOrg(state, UNINSTALLED_ORG, "83333333");

      const ticketResumed = await startTicket(server, SUSPENDED_REPO, 7);
      const reviewResumed = await startReview(server, SUSPENDED_REPO, 9);
      const releaseResumed = await startRelease(server, UNINSTALLED_REPO);

      expect({
        ...paused,
        resumedStatuses: [
          ticketResumed.statusCode,
          reviewResumed.statusCode,
          releaseResumed.statusCode,
        ],
      }).toEqual({
        refusedWhilePaused: [true, true, true],
        startsWhilePaused: { events: [], floorStarts: [] },
        resumedStatuses: [202, 202, 202],
      });
    },
    30_000,
  );

  it.extend({
    spec: "specs/github-decides-repo-access/spec.md#FR-584",
  })(
    "keeps stored context, chunks, graph, and run history readable while an organization's installation is suspended or uninstalled",
    async () => {
      await configureApiEnv();
      const state = buildState([
        seedOnboardedRepo(SUSPENDED_REPO, "2001"),
        seedOnboardedRepo(UNINSTALLED_REPO, "2002"),
      ]);
      const pool = createApiPool(state);

      setPool(pool as never);
      const server = buildServer(() => pool as never);

      const contextRes = await server.inject({
        method: "GET",
        url: `/api/context?repo=${SUSPENDED_REPO}`,
        headers: AUTH,
      });
      const chunksRes = await server.inject({
        method: "GET",
        url: `/api/chunks?repo=${SUSPENDED_REPO}`,
        headers: AUTH,
      });
      const graphRes = await server.inject({
        method: "GET",
        url: `/api/graph?repo=${UNINSTALLED_REPO}`,
        headers: AUTH,
      });
      const runsRes = await server.inject({
        method: "GET",
        url: `/api/assembly-runs?repo=${SUSPENDED_REPO}&engine=lore`,
        headers: AUTH,
      });

      expect({
        statuses: [
          contextRes.statusCode,
          chunksRes.statusCode,
          graphRes.statusCode,
          runsRes.statusCode,
        ],
        contextText: (contextRes.result as { text: string | null }).text,
        chunkCount: (chunksRes.result as { chunks: unknown[] }).chunks.length,
        graphEdges: (graphRes.result as unknown[]).length,
        runCount: (runsRes.result as { runs: unknown[] }).runs.length,
      }).toEqual({
        statuses: [200, 200, 200, 200],
        contextText: "Stored architecture overview",
        chunkCount: 1,
        graphEdges: 1,
        runCount: 1,
      });
    },
  );
});

async function runPausedOnboards(
  server: ReturnType<typeof buildServer>,
  state: HarnessState,
) {
  const suspendedRefused = REFUSED_STATUSES.includes(
    (await postOnboard(server, SUSPENDED_REPO)).statusCode,
  );
  const uninstalledRefused = REFUSED_STATUSES.includes(
    (await postOnboard(server, UNINSTALLED_REPO)).statusCode,
  );

  return {
    suspendedRefused,
    uninstalledRefused,
    reposAfterRefusal: state.repos.map((r) => r.fullName),
    tasksAfterRefusal: [...state.tasksCreated],
  };
}

async function runPausedManualStarts(
  server: ReturnType<typeof buildServer>,
  state: HarnessState,
) {
  const refusedWhilePaused = [
    REFUSED_STATUSES.includes(
      (await startTicket(server, SUSPENDED_REPO, 7)).statusCode,
    ),
    REFUSED_STATUSES.includes(
      (await startReview(server, SUSPENDED_REPO, 9)).statusCode,
    ),
    REFUSED_STATUSES.includes(
      (await startRelease(server, UNINSTALLED_REPO)).statusCode,
    ),
  ];

  return {
    refusedWhilePaused,
    startsWhilePaused: {
      events: [...state.eventsWritten],
      floorStarts: [...state.floorStarts],
    },
  };
}

async function bootApiServer(state: HarnessState) {
  const pool = createApiPool(state);

  setPool(pool as never);
  stubApiFetch(state);

  return buildServer(() => pool as never);
}

async function configureApiEnv(): Promise<void> {
  process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  process.env.LORE_API_URL = "http://lore-api.test";
  process.env.LORE_UI_URL = "http://lore-ui.test";
  process.env.LORE_WEBHOOK_URL = "https://lore.test/api/webhook/github";
  process.env.LORE_WEBHOOK_SECRET = "shared-webhook-secret";
  process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = createHash("sha256")
    .update("enc-key")
    .digest("hex");
  process.env.FLOOR_API_URL = "http://floor.test";
  process.env.FLOOR_SERVICE_TOKEN = "floor-token";
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = await RSA_PRIVATE_KEY;
  process.env.GITHUB_APP_INSTALLATION_ID = "99999999";
  process.env.GITHUB_ORG = ACTIVE_ORG;
  process.env.GITHUB_ORGS = `${ACTIVE_ORG},${SUSPENDED_ORG},${UNINSTALLED_ORG}`;
}

function buildState(repos: RepoState[]): HarnessState {
  const installations = new Map<string, GithubInstallation>();

  installations.set(ACTIVE_ORG, {
    installationId: "81111111",
    accountLogin: ACTIVE_ORG,
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
    installedAt: FIXED_AT,
    updatedAt: FIXED_AT,
  });
  installations.set(SUSPENDED_ORG, {
    installationId: "82222222",
    accountLogin: SUSPENDED_ORG,
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: FIXED_AT,
    installedAt: FIXED_AT,
    updatedAt: FIXED_AT,
  });

  return {
    installations,
    repos,
    tasksCreated: [],
    eventsWritten: [],
    floorStarts: [],
    githubCalls: [],
  };
}

function seedOnboardedRepo(fullName: string, githubId: string): RepoState {
  const [owner, name] = fullName.split("/");

  return {
    id: `repo-${githubId}`,
    owner,
    name,
    fullName,
    githubId,
    ownerId: "10",
    defaultBranch: "main",
    onboarded: true,
    settings: {
      auto_review: true,
      review_below_write: true,
      implementation_loop: { enabled: true },
      release: { enabled: true },
    },
  };
}

function unsuspendOrg(state: HarnessState, login: string): void {
  const current = state.installations.get(login);

  if (!current) {
    return;
  }
  state.installations.set(login, { ...current, suspendedAt: null });
}

function reinstallOrg(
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

function postOnboard(server: ReturnType<typeof buildServer>, repo: string) {
  return server.inject({
    method: "POST",
    url: "/api/onboard",
    headers: AUTH,
    payload: { repo },
  });
}

function startTicket(
  server: ReturnType<typeof buildServer>,
  repo: string,
  issue: number,
) {
  return server.inject({
    method: "POST",
    url: `/api/repos/${repo}/loops/implementation/tickets/${issue}/start`,
    headers: AUTH,
  });
}

function startReview(
  server: ReturnType<typeof buildServer>,
  repo: string,
  prNumber: number,
) {
  return server.inject({
    method: "POST",
    url: "/api/review/start",
    headers: AUTH,
    payload: { repo, pr_number: prNumber },
  });
}

function startRelease(server: ReturnType<typeof buildServer>, repo: string) {
  return server.inject({
    method: "POST",
    url: `/api/repos/${repo}/release`,
    headers: AUTH,
  });
}

function createApiPool(state: HarnessState) {
  const pool = makePool();
  const runQuery = (sql: string, params: unknown[] = []) => {
    const query = String(sql);

    const stations = upgradedStations(query);

    if (stations) {
      return Promise.resolve(stations);
    }

    if (query.includes("lore.github_installations")) {
      return Promise.resolve(queryInstallations(state, query, params));
    }

    if (query.includes("lore.repos")) {
      return Promise.resolve(queryRepos(state, query, params));
    }

    return Promise.resolve(queryDomainTables(state, query, params));
  };

  useMirrorOwner(async () => null);
  useRunStarts(new PgRunStartStore(pool as never));
  pool.query.mockImplementation(runQuery);
  pool.__client.query.mockImplementation(runQuery);

  return pool;
}

function queryInstallations(
  state: HarnessState,
  sql: string,
  params: unknown[],
) {
  const all = [...state.installations.values()];

  if (sql.includes("lower(account_login) = lower($1)")) {
    const target = String(params[0] ?? "").toLowerCase();
    const rows = all.filter((i) => i.accountLogin.toLowerCase() === target);

    return { rows: rows.map(installationRow), rowCount: rows.length };
  }

  return { rows: all.map(installationRow), rowCount: all.length };
}

function installationRow(entry: GithubInstallation) {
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

function queryRepos(state: HarnessState, sql: string, params: unknown[]) {
  if (sql.includes("INSERT INTO lore.repos")) {
    return insertRepoRow(state, params);
  }

  if (sql.includes("lower(settings->>'public_mirror')")) {
    return { rows: [], rowCount: 0 };
  }

  return selectRepos(state, sql, params);
}

function insertRepoRow(state: HarnessState, params: unknown[]) {
  const fullName = String(params[2] ?? "");
  const repo = seedOnboardedRepo(fullName, String(params[3] ?? "3001"));

  repo.onboarded = false;
  state.repos.push(repo);

  return { rows: [{ id: repo.id }], rowCount: 1 };
}

function selectRepos(state: HarnessState, sql: string, params: unknown[]) {
  if (sql.includes("<>")) {
    return repoConflictResult(state.repos, params);
  }

  if (sql.includes("SELECT team FROM lore.repos")) {
    return { rows: [{ team: null }], rowCount: 1 };
  }
  const matched = matchedRepos(state.repos, String(params[0] ?? ""));

  if (sql.includes("AS onboarded")) {
    return {
      rows: matched.filter((r) => r.onboarded).map(() => ({ onboarded: 1 })),
      rowCount: matched.length,
    };
  }

  return { rows: matched.map(repoRow), rowCount: matched.length };
}

function repoConflictResult(repos: RepoState[], params: unknown[]) {
  const githubId = String(params[0] ?? "");
  const fullName = String(params[1] ?? "").toLowerCase();
  const conflict = repos.filter(
    (r) => r.githubId === githubId && r.fullName.toLowerCase() !== fullName,
  );

  return { rows: conflict, rowCount: conflict.length };
}

function matchedRepos(repos: RepoState[], rawTarget: string): RepoState[] {
  const target = rawTarget.toLowerCase();

  if (!target) {
    return repos;
  }

  return repos.filter(
    (r) =>
      r.fullName.toLowerCase() === target ||
      r.githubId === target ||
      r.id === target,
  );
}

function repoRow(r: RepoState) {
  return {
    ...r,
    full_name: r.fullName,
    github_id: r.githubId,
    owner_id: r.ownerId,
    default_branch: r.defaultBranch,
    onboarding_pr_merged: r.onboarded,
    onboarding_pr_url: null,
    webhook_secret: null,
    ci_auth_mode: "identity",
  };
}

function queryDomainTables(
  state: HarnessState,
  sql: string,
  params: unknown[],
) {
  if (sql.includes("INSERT INTO pipeline.tasks")) {
    state.tasksCreated.push(String(params[2] ?? ""));

    return {
      rows: [
        {
          id: "task-1",
          task_id: "task-1",
          task_type: "onboard",
          status: "pending",
          created_at: FIXED_ISO,
        },
      ],
      rowCount: 1,
    };
  }

  if (sql.includes("INSERT INTO pipeline.events")) {
    state.eventsWritten.push(String(params[0] ?? "event"));

    return { rows: [], rowCount: 1 };
  }

  if (sql.includes(".chunks")) {
    return chunkQueryResult();
  }

  return queryGraphAndRuns(sql);
}

function chunkQueryResult() {
  return {
    rows: [
      {
        id: "chunk-1",
        repo: SUSPENDED_REPO,
        content: "Stored architecture overview",
        content_type: "doc",
        file_path: "README.md",
        ingested_at: FIXED_ISO,
      },
    ],
    rowCount: 1,
  };
}

function queryGraphAndRuns(sql: string) {
  if (sql.includes("memory.edges")) {
    return {
      rows: [
        {
          entity: "svc",
          entity_type: "service",
          relation: "uses",
          related_entity: "postgres",
          related_type: "technology",
          direction: "outgoing",
          properties: {},
          valid_from: FIXED_ISO,
        },
      ],
      rowCount: 1,
    };
  }

  if (sql.includes("FROM pipeline.assembly_runs")) {
    return {
      rows: [
        {
          id: "run-hist-1",
          task_id: "task-hist-1",
          blueprint_name: "code-review",
          status: "completed",
          repo: SUSPENDED_REPO,
          branch: "main",
          pr_number: null,
          subject_key: null,
          outcome: "success",
          failure_reason: null,
          created_at: FIXED_AT,
          started_at: FIXED_AT,
          finished_at: FIXED_AT,
          step_count: "1",
          completed_steps: "1",
        },
      ],
      rowCount: 1,
    };
  }

  return { rows: [], rowCount: 0 };
}

function stubApiFetch(state: HarnessState): void {
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) =>
    Promise.resolve(routeFetch(state, input, init)),
  );
}

function routeFetch(
  state: HarnessState,
  input: string | URL | Request,
  init: RequestInit | undefined,
): Response {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = requestMethodOf(input, init);

  if (url.hostname === "floor.test") {
    return handleFloor(state, url, method);
  }

  if (url.hostname === "api.github.com") {
    return handleGitHub(state, url, method);
  }

  return jsonResponse(404, { error: "not found" });
}

function requestMethodOf(
  input: string | URL | Request,
  init: RequestInit | undefined,
): string {
  const raw = init?.method ?? (input instanceof Request ? input.method : "GET");

  return raw.toUpperCase();
}

function handleFloor(state: HarnessState, url: URL, method: string) {
  if (url.pathname === "/blobs" && method === "POST") {
    return jsonResponse(201, { hash: `sha256-${"a".repeat(64)}` });
  }

  if (method === "GET" && url.pathname.startsWith("/assembly-runs")) {
    return jsonResponse(200, { items: [], nextCursor: null });
  }

  return startFloorResponse(state, url.pathname, method);
}

function startFloorResponse(
  state: HarnessState,
  pathname: string,
  method: string,
) {
  if (method !== "POST" || !pathname.endsWith("/start")) {
    return jsonResponse(404, { error: "not found" });
  }
  state.floorStarts.push(pathname);

  return jsonResponse(201, { run: { id: "run-1" }, joined: false });
}

function handleGitHub(state: HarnessState, url: URL, method: string) {
  const path = decodeURIComponent(url.pathname);

  if (method === "POST" && path.endsWith("/access_tokens")) {
    return githubJson(url, 201, { token: "ghs_test_token" });
  }

  if (path === "/graphql" && method === "POST") {
    return githubJson(url, 200, {
      data: { repository: { pullRequest: { reviewThreads: { nodes: [] } } } },
    });
  }

  return handleGitHubRepo(state, url, path, method);
}

function handleGitHubRepo(
  state: HarnessState,
  url: URL,
  path: string,
  method: string,
) {
  state.githubCalls.push(`${method} ${path}`);
  const repoMatch = /^\/repos\/([^/]+\/[^/]+)(?:\/(.*))?$/.exec(path);

  if (!repoMatch) {
    return githubJson(url, 404, { message: "not found" });
  }

  return dispatchGitHubRepoRoute(url, repoMatch[1], repoMatch[2] ?? "", method);
}

function dispatchGitHubRepoRoute(
  url: URL,
  repo: string,
  rest: string,
  method: string,
): Response {
  const routes: Array<[string, RegExp, () => unknown, number?]> = [
    ["GET", /^$/, () => repoBody(repo)],
    [
      "GET",
      /^git\/ref\/heads\/main$/,
      () => ({ object: { sha: "main-sha-1" } }),
    ],
    [
      "POST",
      /^git\/refs$/,
      () => ({ ref: "refs/heads/lore/onboard/task-1" }),
      201,
    ],
    ["POST", /^issues\/\d+\/comments$/, () => ({ id: 501 }), 201],
    ["GET", /^issues$/, () => [issueBody(repo)]],
    ["GET", /^issues\/\d+$/, () => issueBody(repo)],
    ["GET", /^issues\/\d+\/dependencies\/blocked_by$/, () => []],
    ["GET", /^pulls$/, () => []],
    ["GET", /^pulls\/\d+$/, () => pullBody(repo)],
    ["GET", /^pulls\/\d+\/(commits|reviews|comments|files)$/, () => []],
    [
      "GET",
      /^commits\/[^/]+\/check-runs$/,
      () => ({ total_count: 0, check_runs: [] }),
    ],
    ["GET", /^commits\/[^/]+\/status$/, () => ({ statuses: [] })],
    ["GET", /^hooks$/, () => []],
    ["POST", /^hooks$/, () => ({ id: 77, config: {}, events: [] }), 201],
    ["POST", /^hooks\/\d+\/pings$/, () => ({}), 204],
  ];

  for (const [routeMethod, pattern, bodyFn, status] of routes) {
    if (routeMethod === method && pattern.test(rest)) {
      return githubJson(url, status ?? 200, bodyFn());
    }
  }

  return githubJson(url, 404, { message: "not found" });
}

function repoBody(repo: string) {
  return {
    id: repo === SUSPENDED_REPO ? 3001 : 3002,
    name: repo.split("/")[1],
    full_name: repo,
    default_branch: "main",
    owner: { id: 10, login: repo.split("/")[0] },
  };
}

function issueBody(repo: string) {
  return {
    number: 7,
    title: "Fix issue 7",
    state: "open",
    labels: [],
    html_url: `https://github.com/${repo}/issues/7`,
    created_at: FIXED_ISO,
  };
}

function pullBody(repo: string) {
  return {
    number: 9,
    title: "PR 9",
    head: { ref: "feat/pr-9", sha: "sha-9", repo: { full_name: repo } },
    base: { ref: "main" },
    state: "open",
    html_url: `https://github.com/${repo}/pull/9`,
    labels: [],
    user: { login: "alice", id: 10 },
    draft: false,
  };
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
