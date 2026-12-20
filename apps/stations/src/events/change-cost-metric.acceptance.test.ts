import { createServer, type AddressInfo, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { metrics } from "@opentelemetry/api";
import {
  recordedFloor,
  type FloorRequest,
  type RecordedFloor,
} from "@re-cinq/lore-shared/floor/recorded-floor.js";
import {
  startPrometheusMetrics,
  type PrometheusMetrics,
} from "@re-cinq/lore-shared/otel/prometheus-metrics.js";
import { IssueCollection } from "@re-cinq/lore-shared/project/issues/issues.js";
import type { GitHubPort } from "@re-cinq/lore-shared/project/lib/github-port.js";
import { mapGitHubEvent } from "@re-cinq/lore-shared/project/events/github-map.js";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import {
  loopMergeHandlers,
  withProjectIssues,
  type LoopMergeIssueOps,
} from "./loop-merge-handlers.js";

type RunView = Awaited<ReturnType<FloorRuns["every"]>>[number];
type CostsRow = NonNullable<Awaited<ReturnType<FloorRuns["runCost"]>>>;
type PullOutcome = "merged" | "closed";

interface SeededRun {
  run: RunView;
  cost: CostsRow | null;
}

describe("lore_change_cost_usd acceptance", () => {
  let activeMetrics: PrometheusMetrics | undefined;

  afterEach(async () => {
    await activeMetrics?.stop();
    activeMetrics = undefined;
    metrics.disable();
  });

  it("observes lore_change_cost_usd by repo summing failed, parked, succeeded, and upkeep runs keyed on the merged ticket and excludes other runs", async () => {
    const port = await startMetrics();
    const recorded = recordedFloor(answerForSeededRuns(ticketCostScene()));
    const closePull = createMergeHandler(recorded);

    await closePull(
      closedPull(101, "lore/implementation-loop/issue-42", "merged"),
    );
    await closePull(closedPull(102, "feature/unrelated", "merged"));
    await closePull(
      closedPull(103, "lore/implementation-loop/issue-99", "closed"),
    );
    const body = await fetchMetrics(port);

    expect(changeCostSeries(body, "github.com/acme/app")).toEqual({
      count: 1,
      sum: 5,
    });
    expect(body).toContain("# TYPE lore_change_cost_usd histogram");
    expect(body).toMatch(
      /lore_change_cost_usd_bucket\{[^}]*repo="github\.com\/acme\/app"/,
    );
  });

  it("records nothing on lore_change_cost_usd when any run keyed on the ticket has unknown cost", async () => {
    const recorded = recordedFloor(answerForSeededRuns(unknownCostScene()));
    const closePull = createMergeHandler(recorded);
    const port = await startMetrics();

    await closePull(
      closedPull(104, "lore/implementation-loop/issue-43", "merged"),
    );
    await closePull(
      closedPull(105, "lore/implementation-loop/issue-44", "merged"),
    );
    await closePull(
      closedPull(106, "lore/implementation-loop/issue-45", "merged"),
    );
    await closePull(
      closedPull(107, "lore/implementation-loop/issue-46", "merged"),
    );
    const body = await fetchMetrics(port);

    expect(changeCostSeries(body, "github.com/acme/app")).toEqual({});
  });

  it("records no change cost and still settles the ticket when reading runs or costs from the floor fails", async () => {
    const port = await startMetrics();
    const settled: string[] = [];
    const recorded = recordedFloor(failingFloorAnswer);
    const closePull = createMergeHandler(recorded, settled);

    await closePull(
      closedPull(108, "lore/implementation-loop/issue-47", "merged"),
    );
    const body = await fetchMetrics(port);

    expect(changeCostSeries(body, "github.com/acme/app")).toEqual({});
    expect(settled).toEqual(["task-47:merged"]);
  });

  it("never sums a /costs row the floor answers for a different run than the one asked", async () => {
    const port = await startMetrics();
    const scene = [
      ticketRun("run-50-ok", 50, { outcome: "completed", costUsd: 1 }),
    ];
    const strangerRow = costRowFor("run-elsewhere", { costUsd: 9 });
    const recorded = recordedFloor((request) => {
      const parsedUrl = new URL(request.path, "http://floor.test");

      if (parsedUrl.pathname === "/costs") {
        return { items: [strangerRow] };
      }

      return answerForSeededRuns(scene)(request);
    });
    const closePull = createMergeHandler(recorded);

    await closePull(
      closedPull(109, "lore/implementation-loop/issue-50", "merged"),
    );
    const body = await fetchMetrics(port);

    expect(changeCostSeries(body, "github.com/acme/app")).toEqual({});
  });

  it("never sums a run of another repository the floor lists for the merged ticket", async () => {
    const port = await startMetrics();
    const foreign = ticketRun("run-51-foreign", 51, {
      outcome: "completed",
      costUsd: 7,
    });
    const scene = [
      ticketRun("run-51-ok", 51, { outcome: "completed", costUsd: 2 }),
      { ...foreign, run: { ...foreign.run, repo: "github.com/other/app" } },
    ];
    const recorded = recordedFloor((request) => {
      const parsedUrl = new URL(request.path, "http://floor.test");

      if (parsedUrl.pathname === "/assembly-runs") {
        return { items: scene.map((entry) => entry.run), nextCursor: null };
      }

      return answerForSeededRuns(scene)(request);
    });
    const closePull = createMergeHandler(recorded);

    await closePull(
      closedPull(110, "lore/implementation-loop/issue-51", "merged"),
    );
    const body = await fetchMetrics(port);

    expect(changeCostSeries(body, "github.com/acme/app")).toEqual({
      count: 1,
      sum: 2,
    });
  });

  it("sums 5 dollars for a ticket whose first run was keyed on a plan's task at 3 dollars and whose second on the ticket at 2", async () => {
    const port = await startMetrics();
    const planned = ticketRun("run-57-plan", 57, {
      outcome: "failed",
      costUsd: 3,
    });
    const recorded = recordedFloor(
      answerForSeededRuns([
        {
          ...planned,
          run: { ...planned.run, subjectKey: "backlog:spec-task-t57" },
        },
        ticketRun("run-57-ok", 57, { outcome: "completed", costUsd: 2 }),
      ]),
    );
    const closePull = createMergeHandler(recorded);

    await closePull(
      closedPull(116, "lore/implementation-loop/issue-57", "merged"),
    );
    const body = await fetchMetrics(port);

    expect(changeCostSeries(body, "github.com/acme/app")).toEqual({
      count: 1,
      sum: 5,
    });
  });

  it("sums 4 dollars for a run told only by its branch lore/implementation-loop/issue-58, keyed on backlog:tickets with no issue number", async () => {
    const port = await startMetrics();
    const branchOnly = ticketRun("run-58-branch", 58, {
      outcome: "completed",
      costUsd: 4,
    });
    const { issue_number: _omitted, ...startItems } = branchOnly.run.startItems;
    const recorded = recordedFloor(
      answerForSeededRuns([
        {
          ...branchOnly,
          run: { ...branchOnly.run, subjectKey: "backlog:tickets", startItems },
        },
      ]),
    );
    const closePull = createMergeHandler(recorded);

    await closePull(
      closedPull(117, "lore/implementation-loop/issue-58", "merged"),
    );
    const body = await fetchMetrics(port);

    expect(changeCostSeries(body, "github.com/acme/app")).toEqual({
      count: 1,
      sum: 4,
    });
  });

  it("labels the merged ticket, its first pass, lead time and cost with pipeline_version 59aaaaaaaaaa of the newest ticket run, not of the upkeep run after it", async () => {
    const upkeep = upkeepRun("run-59-upkeep", 59, 118, 1);
    const newest = ticketRun("run-59-new", 59, { outcome: "ok", costUsd: 1 });
    const oldest = ticketRun("run-59-old", 59, { outcome: "ok", costUsd: 1 });
    const recorded = recordedFloor(
      answerForSeededRuns([
        withLineHash(upkeep, "59cccccccccccccc"),
        withLineHash(newest, "59aaaaaaaaaaaaaa"),
        withLineHash(oldest, "59bbbbbbbbbbbbbb"),
      ]),
    );
    const closePull = createFullMergeHandler(recorded);
    const port = await startMetrics();

    await closePull(
      closedPull(118, "lore/implementation-loop/issue-59", "merged"),
    );
    const body = await fetchMetrics(port);

    expect({
      tickets: pipelineVersions(body, "lore_loop_tickets_total"),
      firstPass: pipelineVersions(body, "lore_tickets_first_pass_total"),
      leadTime: pipelineVersions(body, "lore_ticket_lead_time_seconds_count"),
      cost: pipelineVersions(body, "lore_change_cost_usd_count"),
    }).toEqual({
      tickets: ["59aaaaaaaaaa"],
      firstPass: ["59aaaaaaaaaa"],
      leadTime: ["59aaaaaaaaaa", "59aaaaaaaaaa", "59aaaaaaaaaa"],
      cost: ["59aaaaaaaaaa"],
    });
  });

  it("records nothing on lore_change_cost_usd when the floor answers a negative run cost", async () => {
    const port = await startMetrics();
    const recorded = recordedFloor(
      answerForSeededRuns([
        ticketRun("run-52-ok", 52, { outcome: "completed", costUsd: 3 }),
        ticketRun("run-52-negative", 52, {
          outcome: "failed",
          costUsd: -2,
        }),
      ]),
    );
    const closePull = createMergeHandler(recorded);

    await closePull(
      closedPull(111, "lore/implementation-loop/issue-52", "merged"),
    );
    const body = await fetchMetrics(port);

    expect(changeCostSeries(body, "github.com/acme/app")).toEqual({});
  });

  it("never sums a run of another line the floor lists for the merged ticket", async () => {
    const port = await startMetrics();
    const planned = ticketRun("run-53-plan", 53, {
      outcome: "completed",
      costUsd: 4,
    });
    const scene = [
      ticketRun("run-53-ok", 53, { outcome: "completed", costUsd: 2 }),
      { ...planned, run: { ...planned.run, lineId: "plan" } },
    ];
    const recorded = recordedFloor((request) => {
      const parsedUrl = new URL(request.path, "http://floor.test");

      if (parsedUrl.pathname === "/assembly-runs") {
        return { items: scene.map((entry) => entry.run), nextCursor: null };
      }

      return answerForSeededRuns(scene)(request);
    });
    const closePull = createMergeHandler(recorded);

    await closePull(
      closedPull(112, "lore/implementation-loop/issue-53", "merged"),
    );
    const body = await fetchMetrics(port);

    expect(changeCostSeries(body, "github.com/acme/app")).toEqual({
      count: 1,
      sum: 2,
    });
  });

  it("records no change cost and still settles the ticket when only the floor's cost read fails", async () => {
    const port = await startMetrics();
    const settled: string[] = [];
    const scene = [
      ticketRun("run-54-ok", 54, { outcome: "completed", costUsd: 2 }),
    ];
    const recorded = recordedFloor((request) => {
      const parsedUrl = new URL(request.path, "http://floor.test");

      if (parsedUrl.pathname === "/costs") {
        return failingFloorAnswer();
      }

      return answerForSeededRuns(scene)(request);
    });
    const closePull = createMergeHandler(recorded, settled);

    await closePull(
      closedPull(113, "lore/implementation-loop/issue-54", "merged"),
    );
    const body = await fetchMetrics(port);

    expect(changeCostSeries(body, "github.com/acme/app")).toEqual({});
    expect(settled).toEqual(["task-54:merged"]);
  });

  it("records nothing on lore_change_cost_usd when the floor answers a run cost that is not a number", async () => {
    const port = await startMetrics();
    const scene = [
      ticketRun("run-55-ok", 55, { outcome: "completed", costUsd: 3 }),
    ];
    const recorded = recordedFloor((request) => {
      const parsedUrl = new URL(request.path, "http://floor.test");

      if (parsedUrl.pathname === "/costs") {
        return {
          items: [{ ...costRowFor("run-55-ok", { costUsd: 3 }), costUsd: "3" }],
        };
      }

      return answerForSeededRuns(scene)(request);
    });
    const closePull = createMergeHandler(recorded);

    await closePull(
      closedPull(114, "lore/implementation-loop/issue-55", "merged"),
    );
    const body = await fetchMetrics(port);

    expect(changeCostSeries(body, "github.com/acme/app")).toEqual({});
  });

  it("records nothing on lore_change_cost_usd when the floor's cost row does not say how many visits lack a cost", async () => {
    const port = await startMetrics();
    const scene = [
      ticketRun("run-56-ok", 56, { outcome: "completed", costUsd: 3 }),
    ];
    const recorded = recordedFloor((request) => {
      const parsedUrl = new URL(request.path, "http://floor.test");

      if (parsedUrl.pathname === "/costs") {
        const { visitsMissingCost: _omitted, ...row } = costRowFor(
          "run-56-ok",
          { costUsd: 3 },
        )!;

        return { items: [row] };
      }

      return answerForSeededRuns(scene)(request);
    });
    const closePull = createMergeHandler(recorded);

    await closePull(
      closedPull(115, "lore/implementation-loop/issue-56", "merged"),
    );
    const body = await fetchMetrics(port);

    expect(changeCostSeries(body, "github.com/acme/app")).toEqual({});
  });

  async function startMetrics(): Promise<number> {
    const port = await findFreePort();

    activeMetrics = startPrometheusMetrics({
      serviceName: "lore-stations",
      port,
    });

    return port;
  }
});

function createMergeHandler(
  recorded: RecordedFloor,
  settled: string[] = [],
): (params: Record<string, unknown>) => Promise<void> {
  const projectFor = async (
    repo: string,
  ): Promise<{ issues: LoopMergeIssueOps; runs: FloorRuns }> => ({
    issues: new IssueCollection(repo, fakeProjectGitHub()),
    runs: new FloorRuns(repo, recorded.floor),
  });
  const handlers = loopMergeHandlers(
    withProjectIssues(settleDeps(settled), projectFor),
  );
  const onClosed = handlers.get("github.pull_request.closed")!;

  return (params) => onClosed(params, { eventId: "del-1" });
}

function createFullMergeHandler(recorded: RecordedFloor) {
  const github: GitHubPort = {
    ...fakeProjectGitHub(),
    listIssueEvents: async () => [
      {
        event: "labeled",
        label: "priority:high",
        createdAt: "2026-12-01T08:00:00Z",
      },
    ],
  };
  const handlers = loopMergeHandlers(
    withProjectIssues(settleDeps([]), async (repo) => ({
      issues: new IssueCollection(repo, github),
      runs: new FloorRuns(repo, recorded.floor),
      pulls: { listReviews: async () => [] },
    })),
  );
  const onClosed = handlers.get("github.pull_request.closed")!;

  return (params: Record<string, unknown>) =>
    onClosed(params, { eventId: "del-1" });
}

function settleDeps(settled: string[]) {
  return {
    tasks: {
      latestLoopTaskByIssue: async (_repo: string, issueNumber: number) => ({
        id: `task-${issueNumber}`,
        status: "running",
      }),
      setStatusIf: async (id: string, _expected: string, status: string) => {
        settled.push(`${id}:${status}`);

        return true;
      },
      recordEvent: async () => {},
    },
    emitTick: async () => {},
  };
}

function closedPull(
  prNumber: number,
  branch: string,
  outcome: PullOutcome,
): Record<string, unknown> {
  const mapped = mapGitHubEvent(
    "pull_request",
    {
      action: "closed",
      repository: { full_name: "Acme/App" },
      pull_request: {
        number: prNumber,
        merged: outcome === "merged",
        head: { ref: branch },
        base: { ref: "main" },
        created_at: "2026-12-01T10:00:00Z",
        merged_at: outcome === "merged" ? "2026-12-01T12:00:00Z" : null,
        body: "",
        labels: [],
      },
    },
    `del-${prNumber}`,
  );

  return mapped[0].params;
}

function ticketCostScene(): SeededRun[] {
  return [
    ticketRun("run-42-failed", 42, { outcome: "failed", costUsd: 1.25 }),
    ticketRun("run-42-parked", 42, {
      outcome: "completed",
      reason: "parked",
      costUsd: 0.75,
    }),
    ticketRun("run-42-ok", 42, { outcome: "completed", costUsd: 2.5 }),
    upkeepRun("run-42-upkeep", 42, 101, 0.5),
    ticketRun("run-99-other", 99, { outcome: "completed", costUsd: 9 }),
    reviewRun("run-review-101", 101, 3),
  ];
}

function unknownCostScene(): SeededRun[] {
  return [
    ticketRun("run-43-ok", 43, { outcome: "completed", costUsd: 1 }),
    ticketRun("run-43-missing-visit", 43, {
      outcome: "failed",
      costUsd: 0.5,
      visitsMissingCost: 1,
    }),
    ticketRun("run-44-unpriced", 44, {
      outcome: "completed",
      costUsd: 0.25,
      unpriced: ["claude-sonnet-5-5"],
    }),
    ticketRun("run-45-no-row", 45, { outcome: "failed", costUsd: null }),
    ticketRun("run-46-ok", 46, { outcome: "completed", costUsd: 1.5 }),
    upkeepRun("run-46-upkeep-missing", 46, 107, null),
  ];
}

function ticketRun(
  id: string,
  issueNumber: number,
  options: {
    outcome: string;
    reason?: string;
    costUsd: number | null;
    visitsMissingCost?: number;
    unpriced?: string[];
  },
): SeededRun {
  const run: RunView = {
    id,
    lineId: "implementation-loop",
    lineHash: "hash-implementation-loop",
    repo: "github.com/acme/app",
    subjectKey: `backlog:ticket-${issueNumber}`,
    startItems: {
      repo: {
        kind: "git",
        ref: `github.com/acme/app@lore/implementation-loop/issue-${issueNumber}`,
        by: "lore",
      },
      backlog: { kind: "value", ref: `ticket-${issueNumber}`, by: "lore" },
      issue_number: { kind: "value", ref: String(issueNumber), by: "lore" },
    },
    outcome: options.outcome,
    reason: options.reason ?? null,
    createdAt: "2026-12-01T08:00:00Z",
    finishedAt: "2026-12-01T08:15:00Z",
  };

  return { run, cost: costRowFor(id, options) };
}

function upkeepRun(
  id: string,
  issueNumber: number,
  prNumber: number,
  costUsd: number | null,
): SeededRun {
  const run: RunView = {
    id,
    lineId: "implementation-loop",
    lineHash: "hash-implementation-loop",
    repo: "github.com/acme/app",
    subjectKey: `backlog:upkeep-${prNumber}`,
    startItems: {
      repo: {
        kind: "git",
        ref: `github.com/acme/app@lore/implementation-loop/issue-${issueNumber}`,
        by: "lore",
      },
      backlog: { kind: "value", ref: `upkeep-${prNumber}`, by: "lore" },
      issue_number: { kind: "value", ref: String(issueNumber), by: "lore" },
      pr_url: {
        kind: "value",
        ref: `https://github.com/Acme/App/pull/${prNumber}`,
        by: "lore",
      },
    },
    outcome: "completed",
    reason: null,
    createdAt: "2026-12-01T11:00:00Z",
    finishedAt: "2026-12-01T11:10:00Z",
  };

  return { run, cost: costRowFor(id, { costUsd }) };
}

function reviewRun(id: string, prNumber: number, costUsd: number): SeededRun {
  const run: RunView = {
    id,
    lineId: "code-review",
    lineHash: "hash-code-review",
    repo: "github.com/acme/app",
    subjectKey: `pr:github.com/acme/app#${prNumber}`,
    startItems: {
      repo: { kind: "git", ref: "github.com/acme/app@main", by: "lore" },
      pr_url: {
        kind: "value",
        ref: `https://github.com/Acme/App/pull/${prNumber}`,
        by: "lore",
      },
    },
    outcome: "completed",
    reason: null,
    createdAt: "2026-12-01T10:30:00Z",
    finishedAt: "2026-12-01T10:35:00Z",
  };

  return { run, cost: costRowFor(id, { costUsd }) };
}

function withLineHash(seeded: SeededRun, lineHash: string): SeededRun {
  return { ...seeded, run: { ...seeded.run, lineHash } };
}

function pipelineVersions(metricsText: string, series: string): string[] {
  return metricsText
    .split("\n")
    .filter((line) => line.startsWith(`${series}{`))
    .map((line) => parseLabels(line).pipeline_version);
}

function costRowFor(
  runId: string,
  options: {
    costUsd: number | null;
    visitsMissingCost?: number;
    unpriced?: string[];
  },
): CostsRow | null {
  if (options.costUsd === null) {
    return null;
  }

  return {
    key: runId,
    costUsd: options.costUsd,
    tokensIn: 1000,
    tokensOut: 200,
    visits: 2,
    visitsMissingCost: options.visitsMissingCost ?? 0,
    unpriced: options.unpriced ?? [],
  };
}

function answerForSeededRuns(runs: readonly SeededRun[]) {
  return (request: FloorRequest) => {
    const parsedUrl = new URL(request.path, "http://floor.test");

    if (parsedUrl.pathname === "/assembly-runs") {
      return {
        items: runs
          .filter((entry) =>
            matchesRunFilter(entry.run, parsedUrl.searchParams),
          )
          .map((entry) => entry.run),
        nextCursor: null,
      };
    }

    if (parsedUrl.pathname === "/station-runs") {
      return { items: [] };
    }
    const asked = runs.find(
      ({ run }) => parsedUrl.pathname === `/assembly-runs/${run.id}`,
    );

    if (asked) {
      return { run: asked.run, bag: {} };
    }

    if (parsedUrl.pathname === "/costs") {
      return {
        items: runs
          .filter((entry) =>
            matchesCostFilter(entry.run, parsedUrl.searchParams),
          )
          .flatMap((entry) => (entry.cost ? [entry.cost] : [])),
      };
    }

    return undefined;
  };
}

function matchesRunFilter(run: RunView, query: URLSearchParams): boolean {
  return [
    matchesStringFilter(run.repo, query.get("repo")),
    matchesStringFilter(run.lineId, query.get("line")),
    matchesStringFilter(run.subjectKey, query.get("subject")),
    matchesOpenFilter(run, query.get("open")),
    matchesSinceFilter(run.createdAt, query.get("since")),
  ].every(Boolean);
}

function matchesCostFilter(run: RunView, query: URLSearchParams): boolean {
  return [
    matchesStringFilter(run.id, query.get("run")),
    matchesStringFilter(run.repo, query.get("repo")),
    matchesStringFilter(run.lineId, query.get("line")),
    matchesSinceFilter(run.createdAt, query.get("since")),
    matchesUntilFilter(run.createdAt, query.get("until")),
  ].every(Boolean);
}

function matchesStringFilter(
  actual: string | null,
  expected: string | null,
): boolean {
  return expected === null || actual === expected;
}

function matchesOpenFilter(run: RunView, expected: string | null): boolean {
  if (expected === null) {
    return true;
  }

  return expected === "true"
    ? run.finishedAt === null
    : run.finishedAt !== null;
}

function matchesSinceFilter(createdAt: string, since: string | null): boolean {
  return since === null || Date.parse(createdAt) >= Date.parse(since);
}

function matchesUntilFilter(createdAt: string, until: string | null): boolean {
  return until === null || Date.parse(createdAt) < Date.parse(until);
}

function failingFloorAnswer(): Response {
  return new Response(JSON.stringify({ title: "Floor outage", status: 500 }), {
    status: 500,
  });
}

async function fetchMetrics(port: number): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}/metrics`, {
    signal: AbortSignal.timeout(5_000),
  });

  return response.text();
}

const METRIC_LINE =
  /^lore_change_cost_usd_(count|sum)\{([^}]*)\}\s+([0-9.eE+-]+)$/;

function changeCostSeries(
  metricsText: string,
  repo: string,
): { count?: number; sum?: number } {
  const series: { count?: number; sum?: number } = {};

  for (const line of metricsText.split("\n")) {
    const match = METRIC_LINE.exec(line);

    if (!match) {
      continue;
    }
    const [, kind, rawLabels, rawValue] = match;
    const labels = parseLabels(rawLabels);

    if (labels.repo !== repo) {
      continue;
    }
    series[kind as "count" | "sum"] = Number(rawValue);
  }

  return series;
}

function parseLabels(rawLabels: string): Record<string, string> {
  const parsed: Record<string, string> = {};

  for (const match of rawLabels.matchAll(
    /([a-zA-Z_][a-zA-Z0-9_]*)="([^"]*)"/g,
  )) {
    parsed[match[1]] = match[2];
  }

  return parsed;
}

async function findFreePort(): Promise<number> {
  const probe = createServer();

  await listenOnEphemeralPort(probe);
  const { port } = probe.address() as AddressInfo;

  await closeTcpServer(probe);

  return port;
}

function listenOnEphemeralPort(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
}

function closeTcpServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function fakeProjectGitHub(): GitHubPort {
  return {
    name: "fake",
    isConfigured: () => true,
    listIssues: async () => [],
    getIssue: async () => null,
    getFileContent: async () => null,
    listDirectory: async () => [],
    listTree: async () => [],
    getDefaultBranch: async () => "main",
    branchHeadSha: async () => "abc123",
    listBranchHistory: async () => [],
    listTrackerActivity: async () => [],
    listReleases: async () => [],
    listHooks: async () => [],
    listTags: async () => [],
    getIssueLabels: async () => [],
    listOpenBlockers: async () => [],
    createIssue: async (repo, title, _body, labels) => ({
      repo,
      number: 1,
      title,
      state: "open",
      labels: labels ?? [],
    }),
    listLabels: async () => [],
    createLabels: async () => {},
    addSubIssue: async () => {},
    updateIssue: async () => {},
    commentOnIssue: async () => ({ id: 1, url: "" }),
    listIssueComments: async () => [],
    listEveryIssueComment: async () => [],
    permissionOfLogin: async () => "none",
    listIssueEvents: async () => [],
    listLinkedPullRequests: async () => [],
    updateIssueComment: async () => {},
    closeIssue: async () => {},
    addIssueLabel: async () => {},
    removeIssueLabel: async () => {},
    createBranch: async () => {},
    commitFile: async () => {},
    upsertCheckRun: async () => {},
    repository: async () => ({ defaultBranch: "main", visibility: "public" }),
    compareRefs: async () => ({ ahead: 0, behind: 0, files: [] }),
    commitFiles: async () => [],
    commitInfo: async (_repo, sha) => ({ sha, message: "", parents: [] }),
    createBranchAt: async (_repo, name, sha) => ({ name, sha }),
    resetBranch: async (_repo, name, sha) => ({ name, sha }),
    commitChanges: async () => ({ sha: "" }),
  };
}
