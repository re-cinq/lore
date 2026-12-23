import { createHash } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { metrics } from "@opentelemetry/api";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import {
  LEGACY_TOKEN,
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { floorRepoOf } from "@re-cinq/lore-shared/floor/floor-items.js";
import type { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { buildServer } from "../../../app/build-server.js";

type RunView = Awaited<ReturnType<FloorRuns["every"]>>[number];
type VisitView = Awaited<ReturnType<FloorRuns["visits"]>>[number];

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const FLOOR_URL = "http://floor.test";
const READ_SERVICE_TOKEN = "scorecard-quality-read-token";
const BEN_TOKEN = "scorecard-quality-ben-token";
const TOKEN_CREATED_AT = new Date("2023-11-14T22:00:00.000Z");
const FIXED_NOW_MS = Date.parse("2023-11-15T00:00:00.000Z");
const WRITE_SQL_RE =
  /^\s*(insert|update|delete|create|alter|drop|truncate|merge)\b/i;

type FetchHandler = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

interface RecordedQuery {
  sql: string;
  params: unknown[] | undefined;
}

interface SeededTask {
  id: string;
  targetRepo: string;
  issueNumber: number;
  prNumber: number;
  status: string;
  taskType: string;
  createdAt: Date;
}

interface SeededReview {
  state: string;
}

interface Scene {
  tasks: SeededTask[];
  runs: RunView[];
  visitsByRun: Map<string, VisitView[]>;
  reviewsByPr: Map<string, SeededReview[]>;
}

interface ScorecardTilePayload {
  id: string;
  status: string;
  value?: number | null;
}

interface ScorecardPayload {
  window_days: number;
  tiles: ScorecardTilePayload[];
}

let activeFetch: FetchHandler = fallbackFetch;

describe("PDLC Scorecard Quality gate recomputation (T002)", () => {
  useRateLimitSafeClock();

  beforeAll(() => {
    globalThis.fetch = (input, init) => activeFetch(input, init);
  });

  afterAll(() => {
    globalThis.fetch = ORIGINAL_FETCH;
  });

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.FLOOR_API_URL = FLOOR_URL;
    process.env.FLOOR_SERVICE_TOKEN = "test-floor-token";
    process.env.GITHUB_TOKEN = "test-github-token";
    delete process.env.GITHUB_APP_ID;
    delete process.env.GITHUB_APP_PRIVATE_KEY;
    delete process.env.GITHUB_APP_INSTALLATION_ID;
    delete process.env.GITHUB_ORGS;
  });

  afterEach(() => {
    setPool(null as never);
    metrics.disable();
    activeFetch = fallbackFetch;
    process.env = { ...ORIGINAL_ENV };
    vi.clearAllMocks();
  });

  it.extend({
    spec: [
      "specs/pdlc-scorecard/spec.md#FR-002",
      "specs/pdlc-scorecard/spec.md#FR-008",
      "specs/pdlc-scorecard/spec.md#FR-021",
      "specs/pdlc-scorecard/spec.md#FR-013",
      "specs/pdlc-scorecard/spec.md#FR-032",
    ],
  })(
    "recomputes the live Quality gate first-time pass rate across 30-day merged loop tickets matching the factory definition",
    async () => {
      const scene = buildMultiOutcomeScene();
      const issued: RecordedQuery[] = [];
      const server = mountSceneServer(scene, issued);

      const reply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: bearer(READ_SERVICE_TOKEN),
      });
      const body = reply.result as ScorecardPayload;
      const qualityTile = findQualityTile(body.tiles);
      const otherLiveGates = findOtherLiveGates(body.tiles);

      expect({
        status: reply.statusCode,
        hasQualityTile: qualityTile !== undefined,
        qualityStatus: qualityTile?.status ?? null,
        matchesExpectedRate: matchesRate(qualityTile?.value, 2, 8),
        otherLiveGateIds: otherLiveGates.map((tile) => tile.id),
      }).toEqual({
        status: 200,
        hasQualityTile: true,
        qualityStatus: "live",
        matchesExpectedRate: true,
        otherLiveGateIds: [],
      });
    },
  );

  it.extend({
    spec: [
      "specs/pdlc-scorecard/spec.md#FR-009",
      "specs/pdlc-scorecard/spec.md#FR-015",
    ],
  })(
    "recomputes the Quality gate on open with no merge-time writes and scopes it to the viewer's readable repositories",
    async () => {
      const scene = buildScopedRecomputeScene();
      const issued: RecordedQuery[] = [];
      const seenGithubPaths: string[] = [];
      const seenFloorQueries: string[] = [];
      const server = mountSceneServer(scene, issued, {
        seenGithubPaths,
        seenFloorQueries,
      });
      const reader = startTestMetrics();
      const firstReply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: bearer(BEN_TOKEN),
      });

      scene.reviewsByPr.set("acme/app#201", [{ state: "CHANGES_REQUESTED" }]);
      const secondReply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: bearer(BEN_TOKEN),
      });
      const recordedMetricNames = await collectMetricNames(reader);
      const firstQuality = findQualityTile(
        (firstReply.result as ScorecardPayload).tiles,
      );
      const secondQuality = findQualityTile(
        (secondReply.result as ScorecardPayload).tiles,
      );

      expect({
        firstStatus: firstReply.statusCode,
        firstRateMatchesThreeFifths: matchesRate(firstQuality?.value, 3, 5),
        secondStatus: secondReply.statusCode,
        secondRateMatchesTwoFifths: matchesRate(secondQuality?.value, 2, 5),
        touchedSecretGithub: seenGithubPaths.some((path) =>
          path.toLowerCase().includes("other/secret"),
        ),
        touchedSecretFloor: seenFloorQueries.some((query) =>
          query.toLowerCase().includes("other/secret"),
        ),
        hasWriteSql: dataQueriesOf(issued).some((entry) =>
          WRITE_SQL_RE.test(entry.sql),
        ),
        hasScorecardMetric: recordedMetricNames.some((name) =>
          name.includes("scorecard"),
        ),
      }).toEqual({
        firstStatus: 200,
        firstRateMatchesThreeFifths: true,
        secondStatus: 200,
        secondRateMatchesTwoFifths: true,
        touchedSecretGithub: false,
        touchedSecretFloor: false,
        hasWriteSql: false,
        hasScorecardMetric: false,
      });
    },
  );
});

describe("PDLC Scorecard Quality gate refusals (T002 test review)", () => {
  useRateLimitSafeClock();

  beforeAll(() => {
    globalThis.fetch = (input, init) => activeFetch(input, init);
  });

  afterAll(() => {
    globalThis.fetch = ORIGINAL_FETCH;
  });

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.FLOOR_API_URL = FLOOR_URL;
    process.env.FLOOR_SERVICE_TOKEN = "test-floor-token";
    process.env.GITHUB_TOKEN = "test-github-token";
    delete process.env.GITHUB_APP_ID;
    delete process.env.GITHUB_APP_PRIVATE_KEY;
    delete process.env.GITHUB_APP_INSTALLATION_ID;
    delete process.env.GITHUB_ORGS;
  });

  afterEach(() => {
    setPool(null as never);
    activeFetch = fallbackFetch;
    process.env = { ...ORIGINAL_ENV };
    vi.clearAllMocks();
  });

  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-015" })(
    "answers a server error, never a live Quality gate, when GitHub fails to list a PR's reviews",
    async () => {
      const reply = await scorecardWithFailing(
        (url) =>
          url.origin === "https://api.github.com" &&
          url.pathname.endsWith("/reviews"),
        403,
      );

      expect(refusalOf(reply)).toEqual({
        isServerError: true,
        leaksLiveQuality: false,
      });
    },
  );

  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-015" })(
    "answers a server error, never a live Quality gate, when the floor fails to list runs",
    async () => {
      const reply = await scorecardWithFailing(
        (url) => url.origin === FLOOR_URL && url.pathname === "/assembly-runs",
      );

      expect(refusalOf(reply)).toEqual({
        isServerError: true,
        leaksLiveQuality: false,
      });
    },
  );

  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-015" })(
    "answers a server error, never a live Quality gate, when the floor fails to list a run's station visits",
    async () => {
      const reply = await scorecardWithFailing(
        (url) => url.origin === FLOOR_URL && url.pathname === "/station-runs",
      );

      expect(refusalOf(reply)).toEqual({
        isServerError: true,
        leaksLiveQuality: false,
      });
    },
  );
});

async function scorecardWithFailing(
  failing: (url: URL) => boolean,
  status = 503,
) {
  const scene = emptyScene();

  addLoopTicket(scene, {
    repo: "acme/app",
    issue: 61,
    pr: 161,
    visits: [...cleanVisits("run-61"), visit("run-61", "fix-ci", "success")],
    reviews: [{ state: "CHANGES_REQUESTED" }],
  });
  const server = mountSceneServer(scene, []);
  const healthy = activeFetch;

  activeFetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));

    return failing(url)
      ? jsonResponse({ message: "upstream unavailable" }, status)
      : healthy(input, init);
  };

  return server.inject({
    method: "GET",
    url: "/api/analytics/scorecard",
    headers: bearer(BEN_TOKEN),
  });
}

function refusalOf(reply: { statusCode: number; result: unknown }) {
  const tiles = (reply.result as Partial<ScorecardPayload> | null)?.tiles;

  return {
    isServerError: reply.statusCode >= 500,
    leaksLiveQuality:
      Array.isArray(tiles) && findQualityTile(tiles)?.status === "live",
  };
}

function buildMultiOutcomeScene(): Scene {
  const scene = emptyScene();

  addLoopTicket(scene, {
    repo: "acme/app",
    issue: 41,
    pr: 101,
    visits: cleanVisits("run-41"),
    reviews: [{ state: "APPROVED" }],
  });
  addMultiRunTicket(scene, "acme/app", 42, 102);
  addUpkeepFailTicket(scene, "acme/app", 43, 103);
  addLoopTicket(scene, {
    repo: "acme/app",
    issue: 44,
    pr: 104,
    visits: [
      visit("run-44", "tdd-round", "success"),
      visit("run-44", "test-review", "changes_requested"),
    ],
    reviews: [{ state: "APPROVED" }],
  });
  addLoopTicket(scene, {
    repo: "acme/app",
    issue: 45,
    pr: 105,
    visits: [...cleanVisits("run-45"), visit("run-45", "fix-ci", "success")],
    reviews: [{ state: "APPROVED" }],
  });
  addLoopTicket(scene, {
    repo: "acme/app",
    issue: 46,
    pr: 106,
    visits: [
      ...cleanVisits("run-46"),
      visit("run-46", "fix-review", "success"),
    ],
    reviews: [{ state: "APPROVED" }],
  });
  addLoopTicket(scene, {
    repo: "acme/app",
    issue: 47,
    pr: 107,
    visits: cleanVisits("run-47"),
    reviews: [{ state: "CHANGES_REQUESTED" }, { state: "APPROVED" }],
  });
  addLoopTicket(scene, {
    repo: "acme/app",
    issue: 48,
    pr: 108,
    visits: cleanVisits("run-48"),
    reviews: [],
  });
  addNonQualifyingTasks(scene);

  return scene;
}

function addNonQualifyingTasks(scene: Scene): void {
  scene.tasks.push(
    {
      id: "task-non-loop",
      targetRepo: "acme/app",
      issueNumber: 51,
      prNumber: 151,
      status: "merged",
      taskType: "general",
      createdAt: daysAgo(3),
    },
    {
      id: "task-failed-loop",
      targetRepo: "acme/app",
      issueNumber: 52,
      prNumber: 152,
      status: "failed",
      taskType: "implementation-loop",
      createdAt: daysAgo(3),
    },
  );
  addLoopTicket(scene, {
    repo: "acme/app",
    issue: 53,
    pr: 153,
    visits: cleanVisits("run-53"),
    reviews: [{ state: "APPROVED" }],
    daysOld: 45,
  });
}

function buildScopedRecomputeScene(): Scene {
  const scene = emptyScene();

  for (const [issue, pr] of [
    [201, 201],
    [202, 202],
    [203, 203],
  ] as const) {
    addLoopTicket(scene, {
      repo: "acme/app",
      issue,
      pr,
      visits: cleanVisits(`run-acme-${issue}`),
      reviews: [{ state: "APPROVED" }],
    });
  }

  for (const [issue, pr] of [
    [204, 204],
    [205, 205],
  ] as const) {
    addLoopTicket(scene, {
      repo: "acme/app",
      issue,
      pr,
      visits: [
        ...cleanVisits(`run-acme-${issue}`),
        visit(`run-acme-${issue}`, "fix-ci", "success"),
      ],
      reviews: [{ state: "APPROVED" }],
    });
  }

  for (const [issue, pr] of [
    [301, 301],
    [302, 302],
    [303, 303],
    [304, 304],
    [305, 305],
  ] as const) {
    addLoopTicket(scene, {
      repo: "other/secret",
      issue,
      pr,
      visits: cleanVisits(`run-secret-${issue}`),
      reviews: [{ state: "CHANGES_REQUESTED" }],
    });
  }

  return scene;
}

function emptyScene(): Scene {
  return {
    tasks: [],
    runs: [],
    visitsByRun: new Map(),
    reviewsByPr: new Map(),
  };
}

interface TicketSeed {
  repo: string;
  issue: number;
  pr: number;
  visits: VisitView[];
  reviews: SeededReview[];
  daysOld?: number;
}

function addLoopTicket(scene: Scene, seed: TicketSeed): void {
  const createdAt = daysAgo(seed.daysOld ?? 4);
  const runId = seed.visits[0]?.runId ?? `run-${seed.repo}-${seed.issue}`;
  const taskId = `task-${seed.repo}-${seed.issue}`;

  scene.tasks.push({
    id: taskId,
    targetRepo: seed.repo,
    issueNumber: seed.issue,
    prNumber: seed.pr,
    status: "merged",
    taskType: "implementation-loop",
    createdAt,
  });
  scene.runs.push(
    makeRun({
      id: runId,
      repo: seed.repo,
      subjectKey: `backlog:ticket-${seed.issue}`,
      taskId,
      prNumber: seed.pr,
      createdAt,
      outcome: "success",
    }),
  );
  scene.visitsByRun.set(runId, seed.visits);
  scene.reviewsByPr.set(`${seed.repo}#${seed.pr}`, seed.reviews);
}

function addMultiRunTicket(
  scene: Scene,
  repo: string,
  issue: number,
  pr: number,
): void {
  const firstRunId = `run-${issue}-a`;
  const secondRunId = `run-${issue}-b`;
  const taskId = `task-${repo}-${issue}`;

  scene.tasks.push({
    id: taskId,
    targetRepo: repo,
    issueNumber: issue,
    prNumber: pr,
    status: "merged",
    taskType: "implementation-loop",
    createdAt: daysAgo(4),
  });
  scene.runs.push(
    makeRun({
      id: firstRunId,
      repo,
      subjectKey: `backlog:ticket-${issue}`,
      taskId,
      prNumber: pr,
      createdAt: daysAgo(5),
      outcome: "failed",
    }),
    makeRun({
      id: secondRunId,
      repo,
      subjectKey: `backlog:ticket-${issue}`,
      taskId,
      prNumber: pr,
      createdAt: daysAgo(4),
      outcome: "success",
    }),
  );
  scene.visitsByRun.set(firstRunId, [visit(firstRunId, "dod", "failed")]);
  scene.visitsByRun.set(secondRunId, cleanVisits(secondRunId));
  scene.reviewsByPr.set(`${repo}#${pr}`, [{ state: "APPROVED" }]);
}

function addUpkeepFailTicket(
  scene: Scene,
  repo: string,
  issue: number,
  pr: number,
): void {
  const ticketRunId = `run-${issue}-ticket`;
  const upkeepRunId = `run-${issue}-upkeep`;
  const taskId = `task-${repo}-${issue}`;

  scene.tasks.push({
    id: taskId,
    targetRepo: repo,
    issueNumber: issue,
    prNumber: pr,
    status: "merged",
    taskType: "implementation-loop",
    createdAt: daysAgo(4),
  });
  scene.runs.push(
    makeRun({
      id: ticketRunId,
      repo,
      subjectKey: `backlog:ticket-${issue}`,
      taskId,
      prNumber: pr,
      createdAt: daysAgo(4),
      outcome: "success",
    }),
    makeRun({
      id: upkeepRunId,
      repo,
      subjectKey: `backlog:upkeep-${pr}`,
      taskId,
      prNumber: pr,
      createdAt: daysAgo(3),
      outcome: "success",
    }),
  );
  scene.visitsByRun.set(ticketRunId, cleanVisits(ticketRunId));
  scene.visitsByRun.set(upkeepRunId, [
    visit(upkeepRunId, "sync-pr", "success"),
  ]);
  scene.reviewsByPr.set(`${repo}#${pr}`, [{ state: "APPROVED" }]);
}

interface RunSeed {
  id: string;
  repo: string;
  subjectKey: string;
  taskId: string;
  prNumber: number;
  createdAt: Date;
  outcome: string;
}

function makeRun(seed: RunSeed): RunView {
  return {
    id: seed.id,
    lineId: "implementation-loop",
    lineHash: "loop-hash-1",
    repo: floorRepoOf(seed.repo),
    subjectKey: seed.subjectKey,
    startItems: {
      task_id: { kind: "value", ref: seed.taskId, by: "lore" },
      pr_number: { kind: "value", ref: String(seed.prNumber), by: "lore" },
    },
    createdAt: seed.createdAt.toISOString(),
    outcome: seed.outcome,
    reason: null,
    finishedAt: new Date(seed.createdAt.getTime() + 60_000).toISOString(),
  };
}

function cleanVisits(runId: string): VisitView[] {
  return [
    visit(runId, "dod", "success"),
    visit(runId, "tdd-round", "success"),
    visit(runId, "test-review", "approved"),
  ];
}

function visit(runId: string, nodeId: string, outcome: string): VisitView {
  return {
    id: `${runId}-${nodeId}`,
    runId,
    nodeId,
    iteration: 1,
    stationHash: "station-hash",
    agentDefinitionHash: "agent-hash",
    brief: { needs: {}, iteration: 1 },
    report: { outcome },
    worker: "worker-1",
    branch: null,
    requestedBy: null,
    deadline: "2023-11-15T00:00:00.000Z",
    resumedFrom: null,
    openedAt: "2023-11-10T00:00:00.000Z",
    finishedAt: "2023-11-10T00:05:00.000Z",
    agentSettings: null,
  };
}

function daysAgo(days: number): Date {
  return new Date(FIXED_NOW_MS - days * 86_400_000);
}

interface FetchTaps {
  seenGithubPaths?: string[];
  seenFloorQueries?: string[];
}

function mountSceneServer(
  scene: Scene,
  issued: RecordedQuery[],
  taps: FetchTaps = {},
) {
  const pool = createScenePool(scene, issued);

  setPool(pool as never);
  activeFetch = sceneFetch(scene, taps);

  return buildServer(() => pool as never);
}

function sceneFetch(scene: Scene, taps: FetchTaps): FetchHandler {
  return async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));

    if (url.origin === FLOOR_URL) {
      taps.seenFloorQueries?.push(url.pathname + url.search);

      return answerFloor(scene, url);
    }

    if (url.origin === "https://api.github.com") {
      taps.seenGithubPaths?.push(url.pathname);

      return answerGithub(scene, url);
    }

    return new Response("Not Found", { status: 404 });
  };
}

function answerFloor(scene: Scene, url: URL): Response {
  if (url.pathname === "/assembly-runs") {
    return jsonResponse({
      items: filterRuns(scene.runs, url.searchParams),
      nextCursor: null,
    });
  }
  const runMatch = /^\/assembly-runs\/([^/]+)$/.exec(url.pathname);

  if (runMatch) {
    const found = scene.runs.find((entry) => entry.id === runMatch[1]);

    return found
      ? jsonResponse({ run: found, bag: {} })
      : jsonResponse({ title: "Not Found", status: 404 }, 404);
  }

  return answerFloorDetails(scene, url);
}

function answerFloorDetails(scene: Scene, url: URL): Response {
  if (url.pathname === "/station-runs") {
    const runId = url.searchParams.get("run") ?? "";

    return jsonResponse({ items: scene.visitsByRun.get(runId) ?? [] });
  }

  if (url.pathname.startsWith("/assembly-lines/")) {
    return jsonResponse({
      kind: "assembly-line",
      id: "implementation-loop",
      hash: "loop-hash-1",
      body: { entry: "dod", exit: "done", args: {}, nodes: [], edges: [] },
      archivedAt: null,
      createdBy: null,
      createdAt: "2023-10-01T00:00:00.000Z",
    });
  }

  return jsonResponse({ items: [] });
}

function filterRuns(runs: RunView[], params: URLSearchParams): RunView[] {
  return runs.filter((entry) => matchesRunParams(entry, params));
}

function matchesRunParams(entry: RunView, params: URLSearchParams): boolean {
  const repo = params.get("repo");
  const line = params.get("line");

  if (repo && entry.repo?.toLowerCase() !== repo.toLowerCase()) {
    return false;
  }

  if (line && entry.lineId !== line) {
    return false;
  }

  return matchesSubjectAndSince(entry, params);
}

function matchesSubjectAndSince(
  entry: RunView,
  params: URLSearchParams,
): boolean {
  const subject = params.get("subject");
  const since = params.get("since");

  if (subject && entry.subjectKey !== subject) {
    return false;
  }

  return !since || entry.createdAt >= since;
}

function answerGithub(scene: Scene, url: URL): Response {
  const reviewsMatch = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/reviews$/.exec(
    url.pathname,
  );

  if (reviewsMatch) {
    const key = `${reviewsMatch[1].toLowerCase()}#${reviewsMatch[2]}`;

    return jsonResponse(scene.reviewsByPr.get(key) ?? []);
  }
  const pullMatch = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/.exec(
    url.pathname,
  );

  if (pullMatch) {
    return jsonResponse(pullPayload(pullMatch[1], Number(pullMatch[2])));
  }

  return answerGithubPullList(scene, url);
}

function answerGithubPullList(scene: Scene, url: URL): Response {
  const listMatch = /^\/repos\/([^/]+\/[^/]+)\/pulls$/.exec(url.pathname);

  if (!listMatch) {
    return jsonResponse({ message: "Not Found" }, 404);
  }
  const repo = listMatch[1].toLowerCase();
  const matching = scene.tasks.filter(
    (task) =>
      task.targetRepo.toLowerCase() === repo && task.status === "merged",
  );

  return jsonResponse(
    matching.map((task) => pullPayload(task.targetRepo, task.prNumber)),
  );
}

function pullPayload(repo: string, prNumber: number) {
  return {
    number: prNumber,
    title: `PR ${prNumber}`,
    state: "closed",
    merged: true,
    merged_at: daysAgo(3).toISOString(),
    html_url: `https://github.com/${repo}/pull/${prNumber}`,
    head: { ref: `lore/implementation-loop/issue-${prNumber}`, sha: "abc123" },
    labels: [],
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fallbackFetch(): Promise<Response> {
  return Promise.resolve(new Response("Not Found", { status: 404 }));
}

function createScenePool(scene: Scene, issued: RecordedQuery[]) {
  const pool = makePool();

  pool.query.mockImplementation(
    async (sql: string, params?: unknown[] | undefined) => {
      issued.push({ sql, params });

      return { rows: queryRows(scene, sql, params) };
    },
  );

  return pool;
}

function queryRows(
  scene: Scene,
  sql: string,
  params: unknown[] | undefined,
): unknown[] {
  if (sql.includes("UPDATE pipeline.api_tokens")) {
    return tokenRows(params);
  }

  if (sql.includes("FROM pipeline.github_installations")) {
    return [];
  }

  if (sql.includes("FROM pipeline.tasks")) {
    return taskRows(scene, sql, params);
  }

  return [];
}

function taskRows(
  scene: Scene,
  sql: string,
  params: unknown[] | undefined,
): unknown[] {
  const cutoff = daysAgo(30);
  const allowed = repoFilterOf(params);
  const inScope = scene.tasks.filter(
    (task) =>
      task.createdAt > cutoff &&
      (!allowed || allowed.has(task.targetRepo.toLowerCase())),
  );

  if (sql.toLowerCase().includes("count(")) {
    const mergedCount = inScope.filter(
      (task) => task.status === "merged",
    ).length;

    return [{ total: String(inScope.length), merged: String(mergedCount) }];
  }

  return filteredTaskRows(inScope, sql).map(wireTaskRow);
}

function filteredTaskRows(tasks: SeededTask[], sql: string): SeededTask[] {
  const lower = sql.toLowerCase();
  const onlyMerged = lower.includes("'merged'");
  const onlyLoop = lower.includes("'implementation-loop'");

  return tasks.filter(
    (task) =>
      (!onlyMerged || task.status === "merged") &&
      (!onlyLoop || task.taskType === "implementation-loop"),
  );
}

function wireTaskRow(task: SeededTask) {
  const branch =
    task.taskType === "implementation-loop"
      ? `lore/implementation-loop/issue-${task.issueNumber}`
      : `task/${task.id}`;

  return {
    id: task.id,
    description: `Ticket #${task.issueNumber}`,
    task_type: task.taskType,
    status: task.status,
    target_repo: task.targetRepo,
    target_branch: branch,
    issue_number: task.issueNumber,
    issue_url: `https://github.com/${task.targetRepo}/issues/${task.issueNumber}`,
    pr_number: task.prNumber,
    pr_url: `https://github.com/${task.targetRepo}/pull/${task.prNumber}`,
    created_at: task.createdAt,
    updated_at: task.createdAt,
  };
}

function repoFilterOf(params: unknown[] | undefined): Set<string> | null {
  if (params?.some((entry) => Array.isArray(entry) && entry.length === 0)) {
    return new Set();
  }
  const list = params?.find(
    (entry): entry is string[] =>
      Array.isArray(entry) &&
      entry.length > 0 &&
      entry.every(
        (repoName) => typeof repoName === "string" && repoName.includes("/"),
      ),
  );

  return list ? new Set(list.map((name) => name.toLowerCase())) : null;
}

function findQualityTile(
  tiles: ScorecardTilePayload[],
): ScorecardTilePayload | undefined {
  return tiles.find((tile) => /quality/i.test(tile.id));
}

function findOtherLiveGates(
  tiles: ScorecardTilePayload[],
): ScorecardTilePayload[] {
  return tiles.filter(
    (tile) =>
      tile.status === "live" &&
      /(plan|spec|security|straight)/i.test(tile.id) &&
      !/quality/i.test(tile.id),
  );
}

function matchesRate(
  value: number | null | undefined,
  passed: number,
  total: number,
): boolean {
  if (typeof value !== "number") {
    return false;
  }
  const ratio = passed / total;
  const percent = ratio * 100;

  return Math.abs(value - ratio) < 1e-6 || Math.abs(value - percent) < 1e-6;
}

function startTestMetrics(): PeriodicExportingMetricReader {
  const exporter = new InMemoryMetricExporter(
    AggregationTemporality.CUMULATIVE,
  );
  const reader = new PeriodicExportingMetricReader({
    exporter,
    exportIntervalMillis: 60_000,
  });
  const provider = new MeterProvider({ readers: [reader] });

  metrics.setGlobalMeterProvider(provider);

  return reader;
}

async function collectMetricNames(
  reader: PeriodicExportingMetricReader,
): Promise<string[]> {
  const collected = await reader.collect();

  await reader.shutdown();

  return collected.resourceMetrics.scopeMetrics
    .flatMap((scopeMetric) => scopeMetric.metrics)
    .map((metric) => metric.descriptor.name);
}

function dataQueriesOf(issued: RecordedQuery[]): RecordedQuery[] {
  return issued.filter(
    (entry) => !entry.sql.includes("UPDATE pipeline.api_tokens"),
  );
}

function bearer(token: string) {
  return { authorization: `Bearer ${token}` };
}

function tokenRows(params: unknown[] | undefined): unknown[] {
  const tokensByHash: Record<string, unknown> = {
    [sha256(READ_SERVICE_TOKEN)]: {
      scopes: ["read"],
      kind: "service",
      login: null,
      displayName: null,
      avatarUrl: null,
      repos: [],
      startedAt: null,
      expiresAt: null,
    },
    [sha256(BEN_TOKEN)]: {
      scopes: ["read"],
      kind: "user",
      github_id: "4242",
      login: "ben",
      displayName: "Ben",
      avatarUrl: null,
      repos: ["Acme/App"],
      startedAt: TOKEN_CREATED_AT,
      expiresAt: null,
    },
  };
  const row = tokensByHash[String(params?.[0])];

  return row ? [row] : [];
}

function sha256(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}
