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
import { generateOpenApi } from "../../openapi/build-document.js";
import { routeList } from "../../route-list.js";

type RunView = Awaited<ReturnType<FloorRuns["page"]>>["items"][number];
type VisitView = Awaited<ReturnType<FloorRuns["visits"]>>[number];
type CostsRow = Awaited<ReturnType<FloorRuns["costs"]>>[number];
type FetchHandler = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

interface TileTargetSpec {
  target: string;
  definition: string | null;
}

interface RawTile {
  id: string;
  status: string;
  target?: unknown;
  definition?: unknown;
}

interface RawScorecard {
  window_days: number;
  tiles: RawTile[];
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

interface SeededPull {
  repo: string;
  prNumber: number;
  branch: string;
  merged: boolean;
  openedAt: string;
  mergedAt: string;
}

interface Scene {
  tasks: SeededTask[];
  pulls: SeededPull[];
  runs: RunView[];
  costsByRun: Map<string, CostsRow>;
  visitsByRun: Map<string, VisitView[]>;
  eventsByIssue: Map<
    string,
    Array<{ event: string; label: string; createdAt: string }>
  >;
  reviewsByPr: Map<string, Array<{ state: string }>>;
}

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const FLOOR_URL = "http://floor.test";
const READ_SERVICE_TOKEN = "scorecard-targets-read-token";
const FIXED_NOW_MS = Date.parse("2023-11-15T00:00:00.000Z");

const EXPECTED_TARGETS: Record<string, TileTargetSpec> = {
  plan_gate: {
    target: "> 80%",
    definition:
      "Plans approved without a validate finding left to fix and without being reopened.",
  },
  spec_gate: {
    target: "> 80%",
    definition:
      "Spec pull requests merged without the spec writer stopping for a person and without a request for changes.",
  },
  quality: {
    target: "> 70%",
    definition:
      "Merged loop tickets that passed first time: one run, no test-review send-back, no CI fix, no review fix, no request for changes.",
  },
  security_gate: {
    target: "> 80%",
    definition:
      "Merged loop pull requests whose security checks were green on the first push.",
  },
  straight_through: { target: ">= 40%", definition: null },
  lead_time: { target: "1 week, idea to production", definition: null },
};

const TARGET_IDS = Object.keys(EXPECTED_TARGETS);

let activeFetch: FetchHandler = fallbackFetch;

describe("PDLC Scorecard given targets and gate definitions (T005)", () => {
  useRateLimitSafeClock();

  beforeAll(() => {
    globalThis.fetch = (input, init) => activeFetch(input, init);
  });

  afterAll(() => {
    globalThis.fetch = ORIGINAL_FETCH;
  });

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    delete process.env.FLOOR_API_URL;
    delete process.env.FLOOR_SERVICE_TOKEN;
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
      "specs/pdlc-scorecard/spec.md#FR-006",
      "specs/pdlc-scorecard/spec.md#FR-029",
      "specs/pdlc-scorecard/spec.md#FR-030",
      "specs/pdlc-scorecard/spec.md#FR-031",
      "specs/pdlc-scorecard/spec.md#FR-033",
      "specs/pdlc-scorecard/spec.md#FR-034",
      "specs/pdlc-scorecard/spec.md#FR-038",
    ],
  })(
    "attaches the given target and gate definition to the six Scorecard tiles, keeps straight_through not_measured, and leaves every other tile without target or definition",
    async () => {
      vi.setSystemTime(FIXED_NOW_MS);
      const server = mountSceneServer(emptyScene());
      const reply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: { authorization: `Bearer ${READ_SERVICE_TOKEN}` },
      });
      const tiles = (reply.result as RawScorecard).tiles;
      const straightThrough = tiles.find(
        (tile) => tile.id === "straight_through",
      );

      expect({
        status: reply.statusCode,
        straightThroughStatus: straightThrough?.status ?? null,
        targets: summarizeTargetTiles(tiles),
        extraMetadataTileIds: extraMetadataTileIdsOf(tiles),
      }).toEqual({
        status: 200,
        straightThroughStatus: "not_measured",
        targets: EXPECTED_TARGETS,
        extraMetadataTileIds: [],
      });
    },
  );

  it.extend({
    spec: [
      "specs/pdlc-scorecard/spec.md#FR-014",
      "specs/pdlc-scorecard/spec.md#FR-006",
      "specs/pdlc-scorecard/spec.md#FR-038",
    ],
  })(
    "returns identical given targets and definitions whether floor is unconfigured, zero merged loop tickets exist, or several merged loop tickets are live",
    async () => {
      vi.setSystemTime(FIXED_NOW_MS);
      const noFloorReply = await mountSceneServer(emptyScene()).inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: { authorization: `Bearer ${READ_SERVICE_TOKEN}` },
      });

      configureFloorAndGithub();
      vi.setSystemTime(FIXED_NOW_MS + 120_000);
      const emptyFloorReply = await mountSceneServer(emptyScene()).inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: { authorization: `Bearer ${READ_SERVICE_TOKEN}` },
      });

      vi.setSystemTime(FIXED_NOW_MS + 240_000);
      const liveReply = await mountSceneServer(buildLiveScene()).inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: { authorization: `Bearer ${READ_SERVICE_TOKEN}` },
      });

      expect({
        noFloor: summarizeRegime(noFloorReply),
        emptyFloor: summarizeRegime(emptyFloorReply),
        live: summarizeRegime(liveReply),
      }).toEqual({
        noFloor: expectedRegime("not_measured", "not_measured"),
        emptyFloor: expectedRegime("not_enough_runs", "not_enough_runs"),
        live: expectedRegime("live", "live"),
      });
    },
  );

  it.extend({
    spec: [
      "specs/pdlc-scorecard/spec.md#FR-006",
      "specs/pdlc-scorecard/spec.md#FR-014",
    ],
  })(
    "declares optional target and definition string fields on a Scorecard tile in the OpenAPI document",
    () => {
      const { document } = generateOpenApi(routeList(() => null));
      const tileSchema = scorecardTileOpenApiOf(document.components.schemas);

      expect({
        target: tileSchema.properties.target ?? null,
        definition: tileSchema.properties.definition ?? null,
        targetRequired: tileSchema.required.includes("target"),
        definitionRequired: tileSchema.required.includes("definition"),
      }).toEqual({
        target: { type: "string" },
        definition: { type: "string" },
        targetRequired: false,
        definitionRequired: false,
      });
    },
  );
});

function expectedRegime(qualityStatus: string, leadStatus: string) {
  return {
    status: 200,
    qualityStatus,
    leadStatus,
    targets: EXPECTED_TARGETS,
    extraMetadataTileIds: [],
  };
}

function summarizeRegime(reply: { statusCode: number; result: unknown }) {
  const tiles = (reply.result as RawScorecard).tiles;

  return {
    status: reply.statusCode,
    qualityStatus: tiles.find((tile) => tile.id === "quality")?.status ?? null,
    leadStatus: tiles.find((tile) => tile.id === "lead_time")?.status ?? null,
    targets: summarizeTargetTiles(tiles),
    extraMetadataTileIds: extraMetadataTileIdsOf(tiles),
  };
}

function summarizeTargetTiles(
  tiles: readonly RawTile[],
): Record<string, TileTargetSpec | null> {
  const entries = TARGET_IDS.map((id) => {
    const found = tiles.find((tile) => tile.id === id);

    if (!found) {
      return [id, null] as const;
    }

    return [
      id,
      {
        target: typeof found.target === "string" ? found.target : "",
        definition:
          typeof found.definition === "string" ? found.definition : null,
      },
    ] as const;
  });

  return Object.fromEntries(entries);
}

function extraMetadataTileIdsOf(tiles: readonly RawTile[]): string[] {
  return tiles
    .filter((tile) => !TARGET_IDS.includes(tile.id))
    .filter((tile) => hasTargetOrDefinition(tile))
    .map((tile) => tile.id);
}

function hasTargetOrDefinition(tile: RawTile): boolean {
  return "target" in tile || "definition" in tile;
}

function scorecardTileOpenApiOf(schemas: Record<string, unknown>): {
  properties: Record<string, unknown>;
  required: string[];
} {
  const scorecard = schemas.Scorecard as {
    properties: {
      tiles: {
        items: {
          properties?: Record<string, unknown>;
          required?: string[];
        };
      };
    };
  };
  const tileSchema = scorecard.properties.tiles.items;

  return {
    properties: tileSchema.properties ?? {},
    required: tileSchema.required ?? [],
  };
}

function configureFloorAndGithub(): void {
  process.env.FLOOR_API_URL = FLOOR_URL;
  process.env.FLOOR_SERVICE_TOKEN = "test-floor-token";
  process.env.GITHUB_TOKEN = "test-github-token";
  delete process.env.GITHUB_APP_ID;
  delete process.env.GITHUB_APP_PRIVATE_KEY;
  delete process.env.GITHUB_APP_INSTALLATION_ID;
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

function buildLiveScene(): Scene {
  const scene = emptyScene();

  for (let index = 1; index <= 5; index++) {
    seedMergedLoopTicket(scene, index);
  }

  return scene;
}

function seedMergedLoopTicket(scene: Scene, index: number): void {
  const issue = 10 + index;
  const pr = 100 + index;
  const mergedAt = new Date(FIXED_NOW_MS - index * 86_400_000);
  const queuedAt = new Date(mergedAt.getTime() - index * 3_600_000);
  const openedAt = new Date(mergedAt.getTime() - index * 1_800_000);
  const taskId = `task-acme-${issue}`;
  const runId = `run-acme-${issue}`;

  scene.tasks.push({
    id: taskId,
    targetRepo: "acme/app",
    issueNumber: issue,
    prNumber: pr,
    status: "merged",
    taskType: "implementation-loop",
    createdAt: mergedAt,
  });
  scene.pulls.push({
    repo: "acme/app",
    prNumber: pr,
    branch: `lore/implementation-loop/issue-${issue}`,
    merged: true,
    openedAt: openedAt.toISOString(),
    mergedAt: mergedAt.toISOString(),
  });
  scene.eventsByIssue.set(`acme/app#${issue}`, [
    {
      event: "labeled",
      label: "priority:medium",
      createdAt: queuedAt.toISOString(),
    },
  ]);
  seedFloorRecords(scene, { issue, pr, taskId, runId, queuedAt });
}

function seedFloorRecords(
  scene: Scene,
  ids: {
    issue: number;
    pr: number;
    taskId: string;
    runId: string;
    queuedAt: Date;
  },
): void {
  scene.runs.push({
    id: ids.runId,
    lineId: "implementation-loop",
    lineHash: "loop-hash-1",
    repo: floorRepoOf("acme/app"),
    subjectKey: `backlog:ticket-${ids.issue}`,
    startItems: {
      task_id: { kind: "value", ref: ids.taskId, by: "lore" },
      pr_number: { kind: "value", ref: String(ids.pr), by: "lore" },
      issue_number: { kind: "value", ref: String(ids.issue), by: "lore" },
    },
    createdAt: ids.queuedAt.toISOString(),
    outcome: "success",
    reason: null,
    finishedAt: new Date(ids.queuedAt.getTime() + 60_000).toISOString(),
  });
  scene.visitsByRun.set(ids.runId, [
    makeVisit(ids.runId, "dod", "success"),
    makeVisit(ids.runId, "tdd-round", "success"),
    makeVisit(ids.runId, "test-review", "approved"),
  ]);
  scene.reviewsByPr.set(`acme/app#${ids.pr}`, [{ state: "APPROVED" }]);
  scene.costsByRun.set(ids.runId, {
    key: ids.runId,
    costUsd: 2,
    tokensIn: 1000,
    tokensOut: 200,
    visits: 3,
    visitsMissingCost: 0,
    unpriced: [],
  });
}

function makeVisit(runId: string, nodeId: string, outcome: string): VisitView {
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
    openedAt: new Date(FIXED_NOW_MS - 3_600_000).toISOString(),
    finishedAt: new Date(FIXED_NOW_MS - 3_540_000).toISOString(),
    agentSettings: null,
  };
}

function mountSceneServer(scene: Scene) {
  const pool = createScenePool(scene);

  setPool(pool as never);
  activeFetch = createSceneFetch(scene);

  return buildServer(() => pool as never);
}

function createSceneFetch(scene: Scene): FetchHandler {
  return async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));

    if (url.origin === FLOOR_URL) {
      return answerFloor(scene, url);
    }

    if (url.origin === "https://api.github.com") {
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
  if (url.pathname === "/costs") {
    return jsonResponse({ items: [...scene.costsByRun.values()] });
  }

  if (url.pathname === "/station-runs") {
    const runId = url.searchParams.get("run") ?? "";

    return jsonResponse({ items: scene.visitsByRun.get(runId) ?? [] });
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

  return matchesSubject(entry, params.get("subject"));
}

function matchesSubject(entry: RunView, subject: string | null): boolean {
  return !subject || entry.subjectKey === subject;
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

  if (/^\/repos\/[^/]+\/[^/]+\/pulls$/.test(url.pathname)) {
    return jsonResponse(scene.pulls.map(pullPayload));
  }

  return jsonResponse({ message: "Not Found" }, 404);
}

function answerIssueEvents(
  scene: Scene,
  repo: string,
  issueNumber: number,
): Response {
  const events =
    scene.eventsByIssue.get(`${repo.toLowerCase()}#${issueNumber}`) ?? [];

  return jsonResponse(
    events.map((entry) => ({
      event: entry.event,
      label: { name: entry.label },
      created_at: entry.createdAt,
    })),
  );
}

function pullPayload(pull: SeededPull) {
  return {
    number: pull.prNumber,
    title: `PR ${pull.prNumber}`,
    state: "closed",
    merged: pull.merged,
    created_at: pull.openedAt,
    updated_at: pull.mergedAt,
    merged_at: pull.mergedAt,
    html_url: `https://github.com/${pull.repo}/pull/${pull.prNumber}`,
    head: { ref: pull.branch, sha: "abc123" },
    labels: [],
  };
}

function createScenePool(scene: Scene) {
  const pool = makePool();

  pool.query.mockImplementation(
    async (sql: string, params?: unknown[] | undefined) => {
      if (sql.includes("UPDATE pipeline.api_tokens")) {
        return { rows: tokenRows(params) };
      }

      if (sql.includes("FROM pipeline.tasks")) {
        return { rows: taskRows(scene, sql) };
      }

      return { rows: [] };
    },
  );

  return pool;
}

function taskRows(scene: Scene, sql: string): unknown[] {
  if (sql.toLowerCase().includes("count(")) {
    const mergedCount = scene.tasks.filter(
      (task) => task.status === "merged",
    ).length;

    return [{ total: String(scene.tasks.length), merged: String(mergedCount) }];
  }

  return scene.tasks.map((task) => ({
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
  }));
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

function tokenRows(params: unknown[] | undefined): unknown[] {
  const expectedHash = createHash("sha256")
    .update(READ_SERVICE_TOKEN)
    .digest("hex");

  if (String(params?.[0]) !== expectedHash) {
    return [];
  }

  return [
    {
      scopes: ["read"],
      kind: "service",
      login: null,
      displayName: null,
      avatarUrl: null,
      repos: [],
      startedAt: null,
      expiresAt: null,
    },
  ];
}
