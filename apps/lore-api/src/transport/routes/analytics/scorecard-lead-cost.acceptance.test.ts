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
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import {
  LEGACY_TOKEN,
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { floorRepoOf } from "@re-cinq/lore-shared/floor/floor-items.js";
import type { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { buildServer } from "../../../app/build-server.js";

type VisitView = Awaited<ReturnType<FloorRuns["visits"]>>[number];
type RunView = Awaited<ReturnType<FloorRuns["page"]>>["items"][number];
type CostsRow = Awaited<ReturnType<FloorRuns["costs"]>>[number];

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const FLOOR_URL = "http://floor.test";
const READ_SERVICE_TOKEN = "scorecard-lead-cost-read-token";
const BEN_TOKEN = "scorecard-lead-cost-ben-token";
const TOKEN_CREATED_AT = new Date("2023-11-14T22:00:00.000Z");
const FIXED_NOW_MS = Date.parse("2023-11-15T00:00:00.000Z");

type FetchHandler = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

interface SeededTask {
  id: string;
  targetRepo: string;
  issueNumber: number;
  prNumber: number;
  status: string;
  taskType: string;
  createdAt: Date;
}

interface SeededPull {
  repo: string;
  prNumber: number;
  branch: string;
  merged: boolean;
  openedAt: string;
  mergedAt: string | null;
}

interface SeededIssueEvent {
  event: string;
  label?: string;
  createdAt: string;
}

interface Scene {
  tasks: SeededTask[];
  pulls: SeededPull[];
  runs: RunView[];
  costsByRun: Map<string, CostsRow>;
  visitsByRun: Map<string, VisitView[]>;
  eventsByIssue: Map<string, SeededIssueEvent[]>;
  reviewsByPr: Map<string, Array<{ state: string }>>;
}

interface ScorecardTilePayload {
  id: string;
  status: string;
  value?: number | null;
  item_count?: number;
  itemCount?: number;
  median?: number | null;
  median_seconds?: number | null;
  medianSeconds?: number | null;
  p85?: number | null;
  p85_seconds?: number | null;
  p85Seconds?: number | null;
}

interface ScorecardPayload {
  window_days: number;
  tiles: ScorecardTilePayload[];
}

interface FetchTaps {
  seenGithubPaths?: string[];
  seenFloorQueries?: string[];
}

interface LoopPullSeed {
  repo: string;
  issue: number;
  pr: number;
  leadSeconds: number;
  costUsd: number | null;
  daysOld: number;
}

let activeFetch: FetchHandler = fallbackFetch;
let refusalClockStep = 2;

describe("PDLC Scorecard lead time and cost route (T011)", () => {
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

  it.extend({
    spec: [
      "specs/pdlc-scorecard/spec.md#FR-003",
      "specs/pdlc-scorecard/spec.md#FR-009",
      "specs/pdlc-scorecard/spec.md#FR-035",
    ],
  })(
    "returns live median and P85 lead_time and average cost tiles with item counts for 30-day merged loop pulls",
    async () => {
      vi.setSystemTime(FIXED_NOW_MS);
      const server = mountSceneServer(buildSingleRepoScene());
      const reply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: bearer(READ_SERVICE_TOKEN),
      });

      expect(
        summarizeReply(reply, { median: 12_600, p85: 36_000, cost: 3 }),
      ).toEqual({
        status: 200,
        leadStatus: "live",
        leadMedianMatches: true,
        leadP85Matches: true,
        leadCount: 6,
        costStatus: "live",
        costAverageMatches: true,
        costCount: 5,
      });
    },
  );

  it.extend({
    spec: [
      "specs/pdlc-scorecard/spec.md#FR-013",
      "specs/pdlc-scorecard/spec.md#FR-010",
    ],
  })(
    "scopes lead_time and cost tiles to readable repositories and skips GitHub and floor calls for excluded repos",
    async () => {
      vi.setSystemTime(FIXED_NOW_MS + 120_000);
      const seenGithubPaths: string[] = [];
      const seenFloorQueries: string[] = [];
      const server = mountSceneServer(buildMultiRepoScene(), {
        seenGithubPaths,
        seenFloorQueries,
      });
      const benReply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: bearer(BEN_TOKEN),
      });
      const touchedSecretGithub = hasPathFor(seenGithubPaths, "other/secret");
      const touchedSecretFloor = hasPathFor(seenFloorQueries, "other/secret");
      const serviceReply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: bearer(READ_SERVICE_TOKEN),
      });

      expect({
        ben: summarizeReply(benReply, { median: 12_600, p85: 36_000, cost: 3 }),
        touchedSecretGithub,
        touchedSecretFloor,
        service: summarizeReply(serviceReply, {
          median: 36_000,
          p85: 100_000,
          cost: 51.5,
        }),
      }).toEqual({
        ben: {
          status: 200,
          leadStatus: "live",
          leadMedianMatches: true,
          leadP85Matches: true,
          leadCount: 6,
          costStatus: "live",
          costAverageMatches: true,
          costCount: 5,
        },
        touchedSecretGithub: false,
        touchedSecretFloor: false,
        service: {
          status: 200,
          leadStatus: "live",
          leadMedianMatches: true,
          leadP85Matches: true,
          leadCount: 11,
          costStatus: "live",
          costAverageMatches: true,
          costCount: 10,
        },
      });
    },
  );
});

describe("PDLC Scorecard lead time and cost upstream refusals (T011 test review)", () => {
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

  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-003" })(
    "answers a server error, never live lead_time or cost tiles, when GitHub fails to list merged pulls",
    async () => {
      const reply = await leadCostWithFailing(
        (url) =>
          url.origin === "https://api.github.com" &&
          /^\/repos\/[^/]+\/[^/]+\/pulls$/.test(url.pathname),
        403,
      );

      expect(leadCostRefusalOf(reply)).toEqual({
        isServerError: true,
        leadLive: false,
        costLive: false,
      });
    },
  );

  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-041" })(
    "never shows a live lead_time tile when GitHub fails to list every issue's events",
    async () => {
      const reply = await leadCostWithFailing(
        (url) =>
          url.origin === "https://api.github.com" &&
          url.pathname.endsWith("/events"),
        403,
      );

      expect(leadCostRefusalOf(reply).leadLive).toBe(false);
    },
  );

  it.extend({ spec: "specs/pdlc-scorecard/spec.md#FR-041" })(
    "never shows a live cost tile when the floor fails to answer run costs",
    async () => {
      const reply = await leadCostWithFailing(
        (url) => url.origin === FLOOR_URL && url.pathname === "/costs",
      );

      expect(leadCostRefusalOf(reply).costLive).toBe(false);
    },
  );
});

async function leadCostWithFailing(
  failing: (url: URL) => boolean,
  status = 503,
) {
  vi.setSystemTime(FIXED_NOW_MS + refusalClockStep++ * 120_000);
  const server = mountSceneServer(buildSingleRepoScene());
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

function leadCostRefusalOf(reply: { statusCode: number; result: unknown }) {
  const tiles = (reply.result as Partial<ScorecardPayload> | null)?.tiles;
  const liveTile = (id: string) =>
    Array.isArray(tiles) && findTile(tiles, id)?.status === "live";

  return {
    isServerError: reply.statusCode >= 500,
    leadLive: liveTile("lead_time"),
    costLive: liveTile("cost"),
  };
}

function buildSingleRepoScene(): Scene {
  const scene = emptyScene();

  seedAcmeLoopPulls(scene);
  seedIgnoredPulls(scene);

  return scene;
}

function buildMultiRepoScene(): Scene {
  const scene = emptyScene();

  seedAcmeLoopPulls(scene);
  seedSecretLoopPulls(scene);

  return scene;
}

function seedAcmeLoopPulls(scene: Scene): void {
  const entries: Array<[number, number, number, number | null, number]> = [
    [11, 101, 3_600, 1, 2],
    [12, 102, 7_200, 2, 3],
    [13, 103, 10_800, 3, 4],
    [14, 104, 14_400, 4, 5],
    [15, 105, 18_000, 5, 6],
    [16, 106, 36_000, null, 7],
  ];

  for (const [issue, pr, leadSeconds, costUsd, daysOld] of entries) {
    addLoopPull(scene, {
      repo: "acme/app",
      issue,
      pr,
      leadSeconds,
      costUsd,
      daysOld,
    });
  }
}

function seedSecretLoopPulls(scene: Scene): void {
  for (const [issue, pr, daysOld] of [
    [21, 201, 2],
    [22, 202, 3],
    [23, 203, 4],
    [24, 204, 5],
    [25, 205, 6],
  ] as const) {
    addLoopPull(scene, {
      repo: "other/secret",
      issue,
      pr,
      leadSeconds: 100_000,
      costUsd: 100,
      daysOld,
    });
  }
}

function seedIgnoredPulls(scene: Scene): void {
  const openMergedAt = null;
  const openCreated = hoursBefore(daysAgo(2), 5);

  scene.pulls.push(
    {
      repo: "acme/app",
      prNumber: 191,
      branch: "lore/implementation-loop/issue-91",
      merged: false,
      openedAt: openCreated.toISOString(),
      mergedAt: openMergedAt,
    },
    {
      repo: "acme/app",
      prNumber: 192,
      branch: "feature/docs",
      merged: true,
      openedAt: hoursBefore(daysAgo(3), 2).toISOString(),
      mergedAt: daysAgo(3).toISOString(),
    },
    {
      repo: "acme/app",
      prNumber: 193,
      branch: "lore/implementation-loop/issue-93",
      merged: true,
      openedAt: hoursBefore(daysAgo(35), 2).toISOString(),
      mergedAt: daysAgo(35).toISOString(),
    },
  );
}

function emptyScene(): Scene {
  return {
    tasks: [],
    pulls: [],
    runs: [],
    costsByRun: new Map(),
    visitsByRun: new Map(),
    eventsByIssue: new Map(),
    reviewsByPr: new Map(),
  };
}

function addLoopPull(scene: Scene, seed: LoopPullSeed): void {
  const mergedAt = daysAgo(seed.daysOld);
  const openedAt = secondsBefore(mergedAt, Math.floor(seed.leadSeconds / 2));
  const repoSlug = seed.repo.replaceAll("/", "-");
  const taskId = `task-${repoSlug}-${seed.issue}`;

  scene.tasks.push({
    id: taskId,
    targetRepo: seed.repo,
    issueNumber: seed.issue,
    prNumber: seed.pr,
    status: "merged",
    taskType: "implementation-loop",
    createdAt: mergedAt,
  });
  scene.pulls.push({
    repo: seed.repo,
    prNumber: seed.pr,
    branch: `lore/implementation-loop/issue-${seed.issue}`,
    merged: true,
    openedAt: openedAt.toISOString(),
    mergedAt: mergedAt.toISOString(),
  });
  const queuedAt = secondsBefore(mergedAt, seed.leadSeconds);

  scene.eventsByIssue.set(`${seed.repo}#${seed.issue}`, [
    {
      event: "labeled",
      label: "priority:medium",
      createdAt: queuedAt.toISOString(),
    },
  ]);
  seedRunAndCost(scene, {
    seed,
    runId: `run-${repoSlug}-${seed.issue}`,
    taskId,
    queuedAt,
  });
}

function seedRunAndCost(
  scene: Scene,
  options: {
    seed: LoopPullSeed;
    runId: string;
    taskId: string;
    queuedAt: Date;
  },
): void {
  const { seed, runId, taskId, queuedAt } = options;

  scene.runs.push(makeRun(seed, runId, taskId, queuedAt));
  scene.visitsByRun.set(runId, [
    visit(runId, "dod", "success"),
    visit(runId, "tdd-round", "success"),
    visit(runId, "test-review", "approved"),
  ]);
  scene.reviewsByPr.set(`${seed.repo}#${seed.pr}`, [{ state: "APPROVED" }]);

  if (seed.costUsd !== null) {
    scene.costsByRun.set(runId, {
      key: runId,
      costUsd: seed.costUsd,
      tokensIn: 1000,
      tokensOut: 200,
      visits: 3,
      visitsMissingCost: 0,
      unpriced: [],
    });
  }
}

function makeRun(
  seed: LoopPullSeed,
  runId: string,
  taskId: string,
  createdAt: Date,
): RunView {
  return {
    id: runId,
    lineId: "implementation-loop",
    lineHash: "loop-hash-1",
    repo: floorRepoOf(seed.repo),
    subjectKey: `backlog:ticket-${seed.issue}`,
    startItems: {
      task_id: { kind: "value", ref: taskId, by: "lore" },
      pr_number: { kind: "value", ref: String(seed.pr), by: "lore" },
      issue_number: { kind: "value", ref: String(seed.issue), by: "lore" },
    },
    createdAt: createdAt.toISOString(),
    outcome: "success",
    reason: null,
    finishedAt: new Date(createdAt.getTime() + 60_000).toISOString(),
  };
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
    deadline: new Date(FIXED_NOW_MS).toISOString(),
    resumedFrom: null,
    openedAt: new Date(FIXED_NOW_MS - 3600_000).toISOString(),
    finishedAt: new Date(FIXED_NOW_MS - 3540_000).toISOString(),
    agentSettings: null,
  };
}

function mountSceneServer(scene: Scene, taps: FetchTaps = {}) {
  const pool = createScenePool(scene);

  setPool(pool as never);
  activeFetch = createSceneFetch(scene, taps);

  return buildServer(() => pool as never);
}

function createSceneFetch(scene: Scene, taps: FetchTaps): FetchHandler {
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

  if (url.pathname === "/costs") {
    return jsonResponse({
      items: filterCosts(scene, url.searchParams),
    });
  }

  return answerFloorRunOrVisits(scene, url);
}

function answerFloorRunOrVisits(scene: Scene, url: URL): Response {
  const runMatch = /^\/assembly-runs\/([^/]+)$/.exec(url.pathname);

  if (runMatch) {
    const found = scene.runs.find((entry) => entry.id === runMatch[1]);

    return found
      ? jsonResponse({ run: found, bag: {} })
      : jsonResponse({ title: "Not Found", status: 404 }, 404);
  }

  if (url.pathname === "/station-runs") {
    const runId = url.searchParams.get("run") ?? "";

    return jsonResponse({ items: scene.visitsByRun.get(runId) ?? [] });
  }

  return jsonResponse({ items: [] });
}

function filterRuns(runs: RunView[], params: URLSearchParams): RunView[] {
  const repo = params.get("repo");
  const line = params.get("line");

  return runs.filter(
    (entry) =>
      (!repo || entry.repo?.toLowerCase() === repo.toLowerCase()) &&
      (!line || entry.lineId === line),
  );
}

function filterCosts(scene: Scene, params: URLSearchParams): CostsRow[] {
  const runId = params.get("run");
  const repo = params.get("repo");

  return scene.runs
    .filter(
      (entry) =>
        (!runId || entry.id === runId) &&
        (!repo || entry.repo?.toLowerCase() === repo.toLowerCase()),
    )
    .flatMap((entry) => {
      const row = scene.costsByRun.get(entry.id);

      return row ? [row] : [];
    });
}

function answerGithub(scene: Scene, url: URL): Response {
  const eventsMatch = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/events$/.exec(
    url.pathname,
  );

  if (eventsMatch) {
    return answerIssueEvents(scene, eventsMatch[1], Number(eventsMatch[2]));
  }
  const reviewsMatch = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/reviews$/.exec(
    url.pathname,
  );

  if (reviewsMatch) {
    const key = `${reviewsMatch[1].toLowerCase()}#${reviewsMatch[2]}`;

    return jsonResponse(scene.reviewsByPr.get(key) ?? []);
  }

  return answerGithubPulls(scene, url);
}

function answerIssueEvents(
  scene: Scene,
  repo: string,
  issueNumber: number,
): Response {
  const key = `${repo.toLowerCase()}#${issueNumber}`;
  const events = scene.eventsByIssue.get(key) ?? [];

  return jsonResponse(
    events.map((entry) => ({
      event: entry.event,
      ...(entry.label ? { label: { name: entry.label } } : {}),
      created_at: entry.createdAt,
    })),
  );
}

function answerGithubPulls(scene: Scene, url: URL): Response {
  const pullMatch = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/.exec(
    url.pathname,
  );

  if (!pullMatch) {
    return answerGithubPullList(scene, url);
  }
  const repo = pullMatch[1].toLowerCase();
  const prNumber = Number(pullMatch[2]);
  const found = scene.pulls.find(
    (entry) => entry.repo.toLowerCase() === repo && entry.prNumber === prNumber,
  );

  return found
    ? jsonResponse(pullPayload(found))
    : jsonResponse({ message: "Not Found" }, 404);
}

function answerGithubPullList(scene: Scene, url: URL): Response {
  const listMatch = /^\/repos\/([^/]+\/[^/]+)\/pulls$/.exec(url.pathname);

  if (!listMatch) {
    return jsonResponse({ message: "Not Found" }, 404);
  }
  const repo = listMatch[1].toLowerCase();
  const matching = scene.pulls.filter(
    (entry) => entry.repo.toLowerCase() === repo,
  );

  return jsonResponse(matching.map(pullPayload));
}

function pullPayload(pull: SeededPull) {
  return {
    number: pull.prNumber,
    title: `PR ${pull.prNumber}`,
    state: pull.merged ? "closed" : "open",
    merged: pull.merged,
    created_at: pull.openedAt,
    updated_at: pull.mergedAt ?? pull.openedAt,
    merged_at: pull.mergedAt,
    html_url: `https://github.com/${pull.repo}/pull/${pull.prNumber}`,
    head: { ref: pull.branch, sha: "abc123" },
    labels: [],
  };
}

function createScenePool(scene: Scene) {
  const pool = makePool();

  pool.query.mockImplementation(
    async (sql: string, params?: unknown[] | undefined) => ({
      rows: queryRows(scene, sql, params),
    }),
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
  return {
    id: task.id,
    description: `Ticket #${task.issueNumber}`,
    task_type: task.taskType,
    status: task.status,
    target_repo: task.targetRepo,
    target_branch: `lore/implementation-loop/issue-${task.issueNumber}`,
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

function summarizeReply(
  reply: { statusCode: number; result: unknown },
  expected: { median: number; p85: number; cost: number },
) {
  const body = reply.result as ScorecardPayload | undefined;
  const tiles = body ? body.tiles : [];

  return {
    status: reply.statusCode,
    ...summarizeLeadTile(findTile(tiles, "lead_time"), expected),
    ...summarizeCostTile(findTile(tiles, "cost"), expected.cost),
  };
}

function summarizeLeadTile(
  leadTile: ScorecardTilePayload | undefined,
  expected: { median: number; p85: number },
) {
  return {
    leadStatus: leadTile ? leadTile.status : null,
    leadMedianMatches: matchesNumber(medianOf(leadTile), expected.median),
    leadP85Matches: matchesNumber(p85Of(leadTile), expected.p85),
    leadCount: countOf(leadTile),
  };
}

function summarizeCostTile(
  costTile: ScorecardTilePayload | undefined,
  expectedCost: number,
) {
  return {
    costStatus: costTile ? costTile.status : null,
    costAverageMatches: matchesNumber(
      costTile ? costTile.value : undefined,
      expectedCost,
    ),
    costCount: countOf(costTile),
  };
}

function findTile(
  tiles: ScorecardTilePayload[],
  id: string,
): ScorecardTilePayload | undefined {
  return tiles.find((tile) => tile.id === id);
}

function medianOf(
  tile: ScorecardTilePayload | undefined,
): number | null | undefined {
  if (!tile) {
    return undefined;
  }

  return tile.median_seconds ?? tile.medianSeconds ?? tile.median ?? tile.value;
}

function p85Of(
  tile: ScorecardTilePayload | undefined,
): number | null | undefined {
  if (!tile) {
    return undefined;
  }

  return tile.p85_seconds ?? tile.p85Seconds ?? tile.p85;
}

function countOf(tile: ScorecardTilePayload | undefined): number | undefined {
  if (!tile) {
    return undefined;
  }

  return tile.item_count ?? tile.itemCount;
}

function matchesNumber(
  actual: number | null | undefined,
  expected: number,
): boolean {
  return typeof actual === "number" && Math.abs(actual - expected) < 1e-6;
}

function hasPathFor(paths: readonly string[], repo: string): boolean {
  return paths.some((path) => path.toLowerCase().includes(repo.toLowerCase()));
}

function daysAgo(days: number): Date {
  return new Date(FIXED_NOW_MS - days * 86_400_000);
}

function secondsBefore(anchor: Date, seconds: number): Date {
  return new Date(anchor.getTime() - seconds * 1_000);
}

function hoursBefore(anchor: Date, hours: number): Date {
  return new Date(anchor.getTime() - hours * 3_600_000);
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
