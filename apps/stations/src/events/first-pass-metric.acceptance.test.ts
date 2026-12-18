import { createServer, type AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { metrics } from "@opentelemetry/api";
import { recordedFloor } from "@re-cinq/lore-shared/floor/recorded-floor.js";
import {
  startPrometheusMetrics,
  type PrometheusMetrics,
} from "@re-cinq/lore-shared/otel/prometheus-metrics.js";
import { mapGitHubEvent } from "@re-cinq/lore-shared/project/events/github-map.js";
import { IssueCollection } from "@re-cinq/lore-shared/project/issues/issues.js";
import type { GitHubPort } from "@re-cinq/lore-shared/project/lib/github-port.js";
import { PullRequests } from "@re-cinq/lore-shared/project/pulls/pull-requests.js";
import type {
  PullRef,
  PullRequestsPort,
  PullReview,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { loopMergeHandlers, withProjectIssues } from "./loop-merge-handlers.js";

type RunView = Awaited<ReturnType<FloorRuns["every"]>>[number];
type CostedVisit = Awaited<ReturnType<FloorRuns["visits"]>>[number];

const METRIC_NAME = "lore_tickets_first_pass_total";
const REPO = "acme/app";
const METRIC_REPO = "github.com/acme/app";

interface SeededRun {
  run: RunView;
  visits: CostedVisit[];
}

describe("lore_tickets_first_pass_total acceptance", () => {
  let activeMetrics: PrometheusMetrics | undefined;

  afterEach(async () => {
    await activeMetrics?.stop();
    activeMetrics = undefined;
    metrics.disable();
  });

  it("exports lore_tickets_first_pass_total with passed true for a clean single-run merge and passed false for multiple runs, test-review send-back, fix-ci, or changes requested", async () => {
    const { closePull } = createScene({
      seededRuns: multiOutcomeRuns(),
      reviewsByPr: multiOutcomeReviews(),
    });
    const port = await startMetrics();
    const countsAfterEachMerge: Record<string, Record<string, number>> = {};

    for (const [scenario, pull] of [
      [
        "cleanSingleTicketRun",
        mergedPull(101, "lore/implementation-loop/issue-41"),
      ],
      [
        "multipleTicketRuns",
        mergedPull(102, "lore/implementation-loop/issue-42"),
      ],
      [
        "ticketRunWithUpkeepRun",
        mergedPull(103, "lore/implementation-loop/issue-43"),
      ],
      [
        "testReviewSendBack",
        mergedPull(104, "lore/implementation-loop/issue-44"),
      ],
      ["fixCiVisit", mergedPull(105, "lore/implementation-loop/issue-45")],
      [
        "pullReviewChangesRequested",
        mergedPull(106, "lore/implementation-loop/issue-46"),
      ],
      ["fixReviewVisit", mergedPull(107, "lore/implementation-loop/issue-47")],
    ] as const) {
      await closePull(pull);
      countsAfterEachMerge[scenario] = firstPassCounts(
        await fetchMetrics(port),
        METRIC_REPO,
      );
    }

    const body = await fetchMetrics(port);

    expect(body).toContain(`# TYPE ${METRIC_NAME} counter`);
    expect(countsAfterEachMerge).toEqual({
      cleanSingleTicketRun: { true: 1 },
      multipleTicketRuns: { true: 1, false: 1 },
      ticketRunWithUpkeepRun: { true: 1, false: 2 },
      testReviewSendBack: { true: 1, false: 3 },
      fixCiVisit: { true: 1, false: 4 },
      pullReviewChangesRequested: { true: 1, false: 5 },
      fixReviewVisit: { true: 1, false: 6 },
    });
  });

  it("records nothing on lore_tickets_first_pass_total for unmerged closes, non-loop branches, or lookalike loop branches", async () => {
    const settled: string[] = [];
    const { closePull } = createScene({
      seededRuns: [
        {
          run: ticketRun("run-41", 41, "2026-11-27T09:00:00.000Z"),
          visits: cleanVisits("run-41"),
        },
      ],
      settled,
    });
    const port = await startMetrics();

    for (const pull of [
      unmergedPull(201, "lore/implementation-loop/issue-41"),
      mergedPull(202, "feature/unrelated"),
      mergedPull(203, "lore/implementation-loop/issue-41/extra"),
      mergedPull(204, "x/lore/implementation-loop/issue-41"),
      {
        ...mergedPull(205, "lore/implementation-loop/issue-41"),
        merged: "true",
      },
    ]) {
      await closePull(pull);
    }

    const body = await fetchMetrics(port);

    expect(firstPassCounts(body, METRIC_REPO)).toEqual({});
    expect(settled).toEqual([]);
  });

  it("records nothing and still settles the merged ticket when floor or pull-request review lookups fail or find no runs", async () => {
    const settled: string[] = [];
    const floorDown = createScene({
      seededRuns: [],
      settled,
      floorAnswer: () => new Response("floor unavailable", { status: 503 }),
    });
    const reviewsDown = createScene({
      seededRuns: [
        {
          run: ticketRun("run-42", 42, "2026-11-27T09:00:00.000Z"),
          visits: cleanVisits("run-42"),
        },
      ],
      settled,
      listReviews: async () => {
        throw new Error("github 502");
      },
    });
    const noRuns = createScene({ seededRuns: [], settled });
    const port = await startMetrics();

    await floorDown.closePull(
      mergedPull(301, "lore/implementation-loop/issue-41"),
    );
    await reviewsDown.closePull(
      mergedPull(302, "lore/implementation-loop/issue-42"),
    );
    await noRuns.closePull(
      mergedPull(303, "lore/implementation-loop/issue-43"),
    );

    const body = await fetchMetrics(port);

    expect(firstPassCounts(body, METRIC_REPO)).toEqual({});
    expect(settled).toEqual([
      "task-41:merged",
      "task-42:merged",
      "task-43:merged",
    ]);
  });

  it("records nothing on lore_tickets_first_pass_total and still settles when a merged loop pull request carries no numeric pr_number", async () => {
    const settled: string[] = [];
    const { closePull } = createScene({
      seededRuns: [
        {
          run: ticketRun("run-41", 41, "2026-11-27T09:00:00.000Z"),
          visits: cleanVisits("run-41"),
        },
      ],
      settled,
    });
    const { pr_number: _dropped, ...withoutNumber } = mergedPull(
      101,
      "lore/implementation-loop/issue-41",
    );
    const port = await startMetrics();

    await closePull(withoutNumber);
    await closePull({ ...withoutNumber, pr_number: "101" });

    const body = await fetchMetrics(port);

    expect(firstPassCounts(body, METRIC_REPO)).toEqual({});
    expect(settled).toEqual(["task-41:merged", "task-41:merged"]);
  });

  it("records nothing on lore_tickets_first_pass_total and still settles when the floor lists the run but its station visits fail", async () => {
    const settled: string[] = [];
    const seededRuns: SeededRun[] = [
      {
        run: ticketRun("run-41", 41, "2026-11-27T09:00:00.000Z"),
        visits: cleanVisits("run-41"),
      },
    ];
    const { closePull } = createScene({
      seededRuns,
      settled,
      floorAnswer: (path) =>
        new URL(path, "http://floor.test").pathname === "/station-runs"
          ? new Response("floor unavailable", { status: 503 })
          : answerFloor(seededRuns, path),
    });
    const port = await startMetrics();

    await closePull(mergedPull(101, "lore/implementation-loop/issue-41"));

    const body = await fetchMetrics(port);

    expect(firstPassCounts(body, METRIC_REPO)).toEqual({});
    expect(settled).toEqual(["task-41:merged"]);
  });

  it("records nothing on lore_tickets_first_pass_total and still settles when the floor answers the run list with something that is not a run list", async () => {
    const settled: string[] = [];
    const { closePull } = createScene({
      seededRuns: [],
      settled,
      floorAnswer: (path) =>
        new URL(path, "http://floor.test").pathname === "/assembly-runs"
          ? { unexpected: true }
          : undefined,
    });
    const port = await startMetrics();

    await closePull(mergedPull(101, "lore/implementation-loop/issue-41"));

    const body = await fetchMetrics(port);

    expect(firstPassCounts(body, METRIC_REPO)).toEqual({});
    expect(settled).toEqual(["task-41:merged"]);
  });

  it("records nothing on lore_tickets_first_pass_total and still settles when only an upkeep run exists without a ticket run", async () => {
    const settled: string[] = [];
    const { closePull } = createScene({
      seededRuns: [
        {
          run: upkeepRun("run-41-upkeep", 41, 101, "2026-11-27T10:30:00.000Z"),
          visits: [
            visit("run-41-upkeep", "sync-pr", "success"),
            visit("run-41-upkeep", "await-pr", "success"),
          ],
        },
      ],
      settled,
    });
    const port = await startMetrics();

    await closePull(mergedPull(101, "lore/implementation-loop/issue-41"));

    const body = await fetchMetrics(port);

    expect(firstPassCounts(body, METRIC_REPO)).toEqual({});
    expect(settled).toEqual(["task-41:merged"]);
  });

  it("records nothing on lore_tickets_first_pass_total and still settles when first-pass, runs, or pull-request readers are absent", async () => {
    const settled: string[] = [];
    const seededRuns: SeededRun[] = [
      {
        run: ticketRun("run-42", 42, "2026-11-27T09:00:00.000Z"),
        visits: cleanVisits("run-42"),
      },
    ];
    const recorded = recordedFloor((request) =>
      answerFloor(seededRuns, request.path),
    );
    const noReaders = loopMergeHandlers(
      withProjectIssues(createBaseSettle(settled), async (repo) => ({
        issues: new IssueCollection(repo, fakeGitHub()),
      })),
    );
    const noPullsReader = loopMergeHandlers(
      withProjectIssues(createBaseSettle(settled), async (repo) => ({
        issues: new IssueCollection(repo, fakeGitHub()),
        runs: new FloorRuns(repo, recorded.floor),
      })),
    );
    const noRunsReader = loopMergeHandlers(
      withProjectIssues(createBaseSettle(settled), async (repo) => ({
        issues: new IssueCollection(repo, fakeGitHub()),
        pulls: new PullRequests(
          repo,
          fakePulls(new Map<number, PullReview[]>()),
        ),
      })),
    );
    const unconfigured = loopMergeHandlers({
      settle: {
        ...createBaseSettle(settled),
        comment: async () => {},
        removeLabel: async () => {},
        closeIssue: async () => {},
      },
    });
    const port = await startMetrics();

    await noReaders.get("github.pull_request.closed")!(
      mergedPull(101, "lore/implementation-loop/issue-41"),
    );
    await noPullsReader.get("github.pull_request.closed")!(
      mergedPull(102, "lore/implementation-loop/issue-42"),
    );
    await noRunsReader.get("github.pull_request.closed")!(
      mergedPull(103, "lore/implementation-loop/issue-43"),
    );
    await unconfigured.get("github.pull_request.closed")!(
      mergedPull(104, "lore/implementation-loop/issue-44"),
    );

    const body = await fetchMetrics(port);

    expect(firstPassCounts(body, METRIC_REPO)).toEqual({});
    expect(settled).toEqual([
      "task-41:merged",
      "task-42:merged",
      "task-43:merged",
      "task-44:merged",
    ]);
  });

  async function startMetrics(): Promise<number> {
    const port = await findFreePort();

    activeMetrics = startPrometheusMetrics({
      serviceName: "stations",
      port,
    });

    return port;
  }
});

function multiOutcomeRuns(): SeededRun[] {
  return [
    {
      run: ticketRun("run-clean-41", 41, "2026-11-27T09:00:00.000Z"),
      visits: cleanVisits("run-clean-41"),
    },
    {
      run: ticketRun("run-first-42", 42, "2026-11-27T08:00:00.000Z", "failed"),
      visits: [visit("run-first-42", "dod", "failed")],
    },
    {
      run: ticketRun("run-second-42", 42, "2026-11-27T09:00:00.000Z"),
      visits: cleanVisits("run-second-42"),
    },
    {
      run: ticketRun("run-before-upkeep-43", 43, "2026-11-27T09:00:00.000Z"),
      visits: cleanVisits("run-before-upkeep-43"),
    },
    {
      run: upkeepRun("run-43-upkeep", 43, 103, "2026-11-27T10:30:00.000Z"),
      visits: [
        visit("run-43-upkeep", "sync-pr", "success"),
        visit("run-43-upkeep", "await-pr", "success"),
      ],
    },
    {
      run: ticketRun("run-sendback-44", 44, "2026-11-27T09:00:00.000Z"),
      visits: [
        visit("run-sendback-44", "tdd-round", "success", 1),
        visit("run-sendback-44", "await-ci", "success", 1),
        visit("run-sendback-44", "test-review", "changes_requested", 1),
        visit("run-sendback-44", "tdd-round", "success", 2),
        visit("run-sendback-44", "await-ci", "success", 2),
        visit("run-sendback-44", "test-review", "success", 2),
        visit("run-sendback-44", "await-pr", "success", 1),
      ],
    },
    {
      run: ticketRun("run-fix-ci-45", 45, "2026-11-27T09:00:00.000Z"),
      visits: [
        visit("run-fix-ci-45", "test-review", "success", 1),
        visit("run-fix-ci-45", "await-pr", "ci_red", 1),
        visit("run-fix-ci-45", "rerun-ci", "changes_requested", 1),
        visit("run-fix-ci-45", "fix-ci", "success", 1),
        visit("run-fix-ci-45", "await-pr", "success", 2),
      ],
    },
    {
      run: ticketRun("run-pr-rejected-46", 46, "2026-11-27T09:00:00.000Z"),
      visits: cleanVisits("run-pr-rejected-46"),
    },
    {
      run: ticketRun("run-fix-review-47", 47, "2026-11-27T09:00:00.000Z"),
      visits: [
        visit("run-fix-review-47", "test-review", "success", 1),
        visit("run-fix-review-47", "await-pr", "review", 1),
        visit("run-fix-review-47", "fix-review", "success", 1),
        visit("run-fix-review-47", "reply-threads", "success", 1),
        visit("run-fix-review-47", "await-pr", "success", 2),
      ],
    },
  ];
}

function multiOutcomeReviews(): Map<number, PullReview[]> {
  return new Map<number, PullReview[]>([
    [
      101,
      [
        review(1, "COMMENTED", "lore-reviewer[bot]"),
        review(2, "APPROVED", "alice"),
      ],
    ],
    [
      106,
      [review(3, "CHANGES_REQUESTED", "alice"), review(4, "APPROVED", "alice")],
    ],
  ]);
}

interface SceneOptions {
  seededRuns: SeededRun[];
  reviewsByPr?: Map<number, PullReview[]>;
  settled?: string[];
  floorAnswer?: (path: string) => unknown;
  listReviews?: (prNumber: number) => Promise<PullReview[]>;
}

function createScene(options: SceneOptions) {
  const recorded = recordedFloor((request) => {
    if (options.floorAnswer) {
      return options.floorAnswer(request.path);
    }

    return answerFloor(options.seededRuns, request.path);
  });
  const handlers = loopMergeHandlers(
    withProjectIssues(createBaseSettle(options.settled), async (repo) => ({
      issues: new IssueCollection(repo, fakeGitHub()),
      runs: new FloorRuns(repo, recorded.floor),
      pulls: new PullRequests(
        repo,
        fakePulls(
          options.reviewsByPr ?? new Map<number, PullReview[]>(),
          options.listReviews,
        ),
      ),
    })),
  );

  return {
    closePull: async (params: Record<string, unknown>) => {
      await handlers.get("github.pull_request.closed")!(params);
    },
  };
}

function createBaseSettle(settled?: string[]) {
  return {
    tasks: {
      latestLoopTaskByIssue: async (_repo: string, issueNumber: number) => ({
        id: `task-${issueNumber}`,
        status: "completed",
      }),
      setStatusIf: async (id: string, _from: string, to: string) => {
        settled?.push(`${id}:${to}`);

        return true;
      },
      recordEvent: async () => {},
    },
    emitTick: async () => {},
  };
}

function answerFloor(seededRuns: SeededRun[], path: string): unknown {
  const url = new URL(path, "http://floor.test");

  if (url.pathname === "/assembly-runs") {
    const matchingRuns = seededRuns
      .map((entry) => entry.run)
      .filter((run) => matchesRunQuery(run, url.searchParams));

    return { items: matchingRuns, nextCursor: null };
  }

  if (url.pathname === "/station-runs") {
    return answerStationVisits(seededRuns, url.searchParams.get("run"));
  }

  return answerRunById(seededRuns, url.pathname);
}

function answerStationVisits(
  seededRuns: SeededRun[],
  runId: string | null,
): { items: CostedVisit[]; nextCursor: null } {
  const match = seededRuns.find((entry) => entry.run.id === runId);

  return { items: match?.visits ?? [], nextCursor: null };
}

function answerRunById(seededRuns: SeededRun[], pathname: string): unknown {
  const runPrefix = "/assembly-runs/";

  if (!pathname.startsWith(runPrefix)) {
    return undefined;
  }
  const runId = pathname.slice(runPrefix.length);
  const match = seededRuns.find((entry) => entry.run.id === runId);

  return match ? { run: match.run, bag: {} } : undefined;
}

function matchesRunQuery(run: RunView, query: URLSearchParams): boolean {
  return (
    matchesRunField(run.lineId, query.get("line")) &&
    matchesRunField(run.repo, query.get("repo")) &&
    matchesRunSubject(run, query.get("subject")) &&
    matchesRunOpenState(run, query.get("open"))
  );
}

function matchesRunField(
  actual: string | null,
  expected: string | null,
): boolean {
  return !expected || actual === expected;
}

function matchesRunSubject(run: RunView, subject: string | null): boolean {
  if (!subject) {
    return true;
  }

  return run.subjectKey === subject || run.startItems.backlog?.ref === subject;
}

function matchesRunOpenState(run: RunView, open: string | null): boolean {
  if (open === "true") {
    return run.finishedAt === null;
  }

  if (open === "false") {
    return run.finishedAt !== null;
  }

  return true;
}

function ticketRun(
  id: string,
  issueNumber: number,
  createdAt: string,
  outcome = "success",
): RunView {
  return {
    id,
    lineId: "implementation-loop",
    lineHash: "hash-1",
    repo: METRIC_REPO,
    subjectKey: `backlog:ticket-${issueNumber}`,
    startItems: {
      repo: {
        kind: "git",
        ref: `${METRIC_REPO}#lore/implementation-loop/issue-${issueNumber}`,
        by: "start",
      },
      backlog: { kind: "value", ref: `ticket-${issueNumber}`, by: "start" },
      task_id: { kind: "value", ref: `task-${issueNumber}`, by: "start" },
      issue_number: { kind: "value", ref: String(issueNumber), by: "start" },
    },
    outcome,
    reason: null,
    createdAt,
    finishedAt: "2026-11-27T11:30:00.000Z",
  };
}

function upkeepRun(
  id: string,
  issueNumber: number,
  prNumber: number,
  createdAt: string,
): RunView {
  return {
    id,
    lineId: "implementation-loop",
    lineHash: "hash-1",
    repo: METRIC_REPO,
    subjectKey: `backlog:upkeep-${prNumber}`,
    startItems: {
      repo: {
        kind: "git",
        ref: `${METRIC_REPO}#lore/implementation-loop/issue-${issueNumber}`,
        by: "start",
      },
      backlog: { kind: "value", ref: `upkeep-${prNumber}`, by: "start" },
      task_id: { kind: "value", ref: `task-${issueNumber}`, by: "start" },
      issue_number: { kind: "value", ref: String(issueNumber), by: "start" },
      pr_url: {
        kind: "value",
        ref: `https://github.com/${REPO}/pull/${prNumber}`,
        by: "start",
      },
    },
    outcome: "success",
    reason: null,
    createdAt,
    finishedAt: "2026-11-27T11:30:00.000Z",
  };
}

function cleanVisits(runId: string): CostedVisit[] {
  return [
    visit(runId, "sync-start", "success"),
    visit(runId, "brief", "success"),
    visit(runId, "dod", "success"),
    visit(runId, "open-pr", "success"),
    visit(runId, "tdd-round", "success"),
    visit(runId, "await-ci", "success"),
    visit(runId, "test-review", "success"),
    visit(runId, "ready-for-review", "success"),
    visit(runId, "sync-final", "success"),
    visit(runId, "mark-ready", "success"),
    visit(runId, "await-pr", "success"),
  ];
}

function visit(
  runId: string,
  nodeId: string,
  outcome: string,
  iteration = 1,
): CostedVisit {
  return {
    id: `${runId}-${nodeId}-${iteration}`,
    runId,
    nodeId,
    iteration,
    stationHash: null,
    agentDefinitionHash: null,
    brief: { needs: {}, iteration },
    report: { outcome, produced: {} },
    worker: null,
    requestedBy: null,
    branch: null,
    deadline: null,
    openedAt: "2026-11-27T09:05:00.000Z",
    finishedAt: "2026-11-27T09:10:00.000Z",
    resumedFrom: null,
    agentSettings: null,
  };
}

function review(id: number, state: string, user: string): PullReview {
  return {
    id,
    state,
    body: "",
    user,
    submitted_at: "2026-11-27T11:00:00.000Z",
  };
}

function mergedPull(prNumber: number, branch: string): Record<string, unknown> {
  return pullClosedPayload(prNumber, branch, "merged");
}

function unmergedPull(
  prNumber: number,
  branch: string,
): Record<string, unknown> {
  return pullClosedPayload(prNumber, branch, "unmerged");
}

function pullClosedPayload(
  prNumber: number,
  branch: string,
  disposition: "merged" | "unmerged",
): Record<string, unknown> {
  const isMerged = disposition === "merged";
  const mapped = mapGitHubEvent(
    "pull_request",
    {
      repository: { full_name: REPO },
      action: "closed",
      pull_request: {
        number: prNumber,
        merged: isMerged,
        created_at: "2026-11-27T10:00:00.000Z",
        merged_at: isMerged ? "2026-11-27T12:00:00.000Z" : null,
        head: { ref: branch },
        base: { ref: "main" },
        body: `Lore-Task: task-${prNumber}`,
      },
    },
    `delivery-${prNumber}-${disposition}`,
  );
  const closed = mapped.find(
    (entry) => entry.eventName === "github.pull_request.closed",
  );

  return closed?.params ?? {};
}

async function fetchMetrics(port: number): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}/metrics`, {
    signal: AbortSignal.timeout(5_000),
  });

  return response.text();
}

function firstPassCounts(
  metricsText: string,
  repo: string,
): Record<string, number> {
  const counts: Record<string, number> = {};
  const linePattern =
    /^lore_tickets_first_pass_total\{([^}]*)\}\s+([0-9.eE+-]+)$/;

  for (const line of metricsText.split("\n")) {
    const match = linePattern.exec(line);

    if (!match) {
      continue;
    }
    const labels = parseLabels(match[1]);

    if (labels.repo !== repo || !labels.passed) {
      continue;
    }
    counts[labels.passed] = Number(match[2]);
  }

  return counts;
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

  await new Promise<void>((resolve) => {
    probe.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = probe.address() as AddressInfo;

  await new Promise<void>((resolve) => {
    probe.close(() => resolve());
  });

  return port;
}

function fakePulls(
  reviewsByPr: Map<number, PullReview[]>,
  listReviewsOverride?: (prNumber: number) => Promise<PullReview[]>,
): PullRequestsPort {
  return {
    list: async () => [],
    listMergedSince: async () => [],
    listByHead: async () => [],
    get: async () => null,
    comment: async () => {},
    updateIssueComment: async () => {},
    update: async (repo, number) => ({
      repo,
      number,
      title: "",
      branch: "",
      state: "closed",
      labels: [],
      url: "",
    }),
    markReady: async () => {},
    close: async () => {},
    createReview: async () => {},
    replyToReviewComment: async () => {},
    review: async () => {},
    addLabel: async () => {},
    enablePullRequestAutoMerge: async () => {},
    // eslint-disable-next-line re-lint/no-negative-names
    disablePullRequestAutoMerge: async () => {},
    getBranchRule: async () => ({
      requiredApprovals: 0,
      codeOwnersReview: false,
      requiredChecks: [],
    }),
    getMergeability: async () => ({ mergeable: null, state: "unknown" }),
    netChange: async () => null,
    updateBranch: async () => ({ updated: false, reason: "fake" }),
    merge: async () => {},
    open: async (repo, branch, { title }): Promise<PullRef> => ({
      repo,
      number: 1,
      title,
      branch,
      state: "open",
      labels: [],
      url: "",
    }),
    getDiff: async () => "",
    listReviews: async (_repo, prNumber) =>
      listReviewsOverride
        ? listReviewsOverride(prNumber)
        : (reviewsByPr.get(prNumber) ?? []),
    listComments: async () => [],
    listReviewThreads: async () => [],
    resolveReviewThread: async () => {},
    listIssueComments: async () => [],
    listCommits: async () => [],
    isMerged: async () => true,
    isClosed: async () => true,
    getStats: async () => ({
      files_changed: 0,
      additions: 0,
      deletions: 0,
      comments: 0,
      merged_at: null,
      created_at: "",
    }),
    changedFileCount: async () => 0,
    ciConclusion: async () => "none",
    listFiles: async () => [],
    getChangedFiles: async () => [],
    listFileChanges: async () => [],
    listChecks: async () => [],
    failedJob: async () => null,
    listBranchCommits: async () => [],
    jobLog: async () => null,
    checksOf: async () => ({ checkRuns: [], statuses: [] }),
    jobRun: async () => ({ runId: 0, runAttempt: 1 }),
    rerunFailedJobs: async () => {},
  };
}

function fakeGitHub(): GitHubPort {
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
