import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  planRun,
  planVisit,
  recordedPlanFloor,
} from "@re-cinq/lore-shared/floor/recorded-plan-floor.js";
import {
  handleLoopRunClosed,
  type ClosedLoopRun,
  type LoopRunClosedDeps,
} from "@re-cinq/lore-shared/backlog/loop-run-closed.js";
import { floorCiWaitSweep } from "./floor-ci-wait.js";
import { prReportForRun } from "./park-readers.js";
import type { PrReadyCheckDeps } from "./sweep-contract.js";

type VisitView = ReturnType<typeof planVisit>;

interface PipelineEdge {
  from: string;
  to: string;
  on: string;
  iteration_max?: number;
}

interface ImplementationLoopDoc {
  line: {
    nodes: Array<{ id: string }>;
    edges: PipelineEdge[];
  };
}

interface PrScene {
  headSha: string;
  committedAt: string;
  peopleThreads?: NonNullable<PrReadyCheckDeps["prPeopleThreads"]>;
  peopleReviews?: NonNullable<PrReadyCheckDeps["prPeopleReviews"]>;
}

const REPO = "re-cinq/app";
const FLOOR_REPO = "github.com/re-cinq/app";
const PR_URL = "https://github.com/re-cinq/app/pull/42";
const BRANCH = "lore/implementation-loop/issue-42";
const NOW = "2026-12-20T10:10:00Z";
const INITIAL_SHA = "sha-1";

describe("implementation-loop fix-review parking acceptance", () => {
  it.extend({ spec: "specs/external-floor/spec.md#FR12.30" })(
    "parks the run with the pull request open after one fix-review visit when fix-review answers changes_requested with no new commit and the review is unchanged",
    async () => {
      const walk = await walkFixReviewLoop({
        headSha: INITIAL_SHA,
        committedAt: "2026-12-20T09:55:00Z",
      });
      const settlement = await settleClosedRun(walk.runOutcome, walk.visits);

      expect(
        walk.visits.map(
          (visit) => `${visit.nodeId}:${visit.report?.outcome ?? "pending"}`,
        ),
      ).toEqual([
        "open-pr:success",
        "await-pr:review",
        "fix-review:changes_requested",
        "reply-threads:success",
        "await-pr:failed",
      ]);
      expect(walk.runOutcome).toBe("success");
      expect(settlement).toEqual({
        labels: ["lore:blocked"],
        closedPr: false,
        closedIssue: false,
        commentHasPrUrl: true,
      });
    },
  );

  it.extend({ spec: "specs/external-floor/spec.md#FR12.30" })(
    "parks on an unchanged head after fix-review answered changes_requested, and sends the pull request to fix-review again once a new review lands on a new head",
    async () => {
      const visits = await visitsAfterOneFixReview({
        headSha: INITIAL_SHA,
        committedAt: "2026-12-20T09:55:00Z",
      });
      const unchanged = await judgeParkedAwaitPr(visits, {
        headSha: INITIAL_SHA,
        committedAt: "2026-12-20T09:55:00Z",
      });
      const newHead = await judgeParkedAwaitPr(visits, {
        headSha: "sha-2",
        committedAt: "2026-12-20T10:05:00Z",
      });

      expect(unchanged.outcome).toBe("failed");
      expect(newHead.outcome).toBe("review");
    },
  );

  it.extend({ spec: "specs/external-floor/spec.md#FR12.30" })(
    "parks on an unchanged head when only Lore's review holds, and still sends the pull request to fix-review on the same head when a person requests changes",
    async () => {
      const visits = await visitsAfterOneFixReview({
        headSha: INITIAL_SHA,
        committedAt: "2026-12-20T09:55:00Z",
      });
      const loreOnly = await judgeParkedAwaitPr(visits, {
        headSha: INITIAL_SHA,
        committedAt: "2026-12-20T09:55:00Z",
      });
      const personRequested = await judgeParkedAwaitPr(visits, {
        headSha: INITIAL_SHA,
        committedAt: "2026-12-20T09:55:00Z",
        peopleReviews: async () => [
          {
            reviewId: 901,
            author: "alice",
            body: "Please keep the validation error message explicit.",
            submittedAt: "2026-12-20T10:02:00Z",
          },
        ],
      });

      expect(loreOnly.outcome).toBe("failed");
      expect(personRequested.outcome).toBe("review");
    },
  );
});

async function walkFixReviewLoop(prScene: PrScene) {
  const line = loadImplementationLoop();
  const visits: VisitView[] = [
    planVisit(
      "open-pr",
      { outcome: "success", produced: { pr_url: PR_URL } },
      { id: "visit-open-pr-1", iteration: 1 },
    ),
  ];
  const counts = new Map<string, number>();
  let current = "await-pr";
  let step = 0;

  while (step < 25) {
    step += 1;
    const report = await visitStep(current, step, visits, prScene);
    const edge = edgeFor(line.edges, current, report.outcome);
    const key = `${edge.from}:${edge.on}->${edge.to}`;
    const nextCount = (counts.get(key) ?? 0) + 1;

    counts.set(key, nextCount);

    if (edge.iteration_max !== undefined && nextCount > edge.iteration_max) {
      return { runOutcome: "iteration_max", visits };
    }

    if (edge.to === "done") {
      return { runOutcome: "success", visits };
    }
    current = edge.to;
  }

  return { runOutcome: "exceeded_steps", visits };
}

async function visitStep(
  nodeId: string,
  step: number,
  visits: VisitView[],
  prScene: PrScene,
): Promise<NonNullable<VisitView["report"]>> {
  const visitId = `visit-${nodeId}-${step}`;

  if (nodeId !== "await-pr") {
    const report = stationReport(nodeId);

    visits.push(planVisit(nodeId, report, { id: visitId, iteration: step }));

    return report;
  }

  visits.push(planVisit("await-pr", null, { id: visitId, iteration: step }));
  const report = await judgeParkedAwaitPr(visits, prScene);

  visits[visits.length - 1] = planVisit("await-pr", report, {
    id: visitId,
    iteration: step,
  });

  return report;
}

function stationReport(nodeId: string): NonNullable<VisitView["report"]> {
  return nodeId === "fix-review"
    ? { outcome: "changes_requested", produced: { thread_replies: "[]" } }
    : { outcome: "success" };
}

function edgeFor(
  edges: readonly PipelineEdge[],
  from: string,
  on: string,
): PipelineEdge {
  const edge = edges.find(
    (candidate) => candidate.from === from && candidate.on === on,
  );

  enforceTrue(edge !== undefined, Error, `No edge from ${from} on ${on}`);

  return edge;
}

const NODE_TYPES: Partial<Record<string, "pr_review" | "retrospective">> = {
  "await-pr": "pr_review",
  done: "retrospective",
};

async function settleClosedRun(runOutcome: string, visits: VisitView[]) {
  const line = loadImplementationLoop();
  const labels: string[] = [];
  const comments: string[] = [];
  let closedPr = false;
  let closedIssue = false;
  const closedRun: ClosedLoopRun = {
    id: "run-loop",
    repo: REPO,
    blueprintName: "implementation-loop",
    taskId: "task-42",
    branch: BRANCH,
    args: { pr_url: PR_URL, pr_number: 42 },
    graph: {
      name: "implementation-loop",
      entry: "sync-start",
      exit: "done",
      nodes: line.nodes.map((node) => ({
        id: node.id,
        type: NODE_TYPES[node.id] ?? "agent",
        station: node.id,
        station_inherited: true,
      })),
      edges: [],
    },
  };
  const stationRows = [
    ...visits.map((visit) => ({
      nodeId: visit.nodeId,
      iteration: visit.iteration,
      outcome: visit.report?.outcome ?? null,
    })),
    ...(runOutcome === "success"
      ? [{ nodeId: "done", iteration: 1, outcome: "success" }]
      : []),
  ];
  const deps: LoopRunClosedDeps = {
    recordWhy: async () => {},
    getTaskIssueNumber: async () => 42,
    listStationRuns: async () => stationRows,
    priorInfraFailures: async () => 0,
    maxInfraDeferrals: 3,
    addLabel: async (_repo, _number, label) => {
      labels.push(label);
    },
    comment: async (_repo, _number, body) => {
      comments.push(body);
    },
    closeIssue: async () => {
      closedIssue = true;
    },
    closePr: async () => {
      closedPr = true;
    },
    emitTick: async () => {},
  };

  await handleLoopRunClosed(
    closedRun,
    runOutcome === "success" ? "completed" : "failed",
    runOutcome === "success" ? undefined : runOutcome,
    deps,
  );

  return {
    labels,
    closedPr,
    closedIssue,
    commentHasPrUrl: comments.some((body) => body.includes(PR_URL)),
  };
}

async function visitsAfterOneFixReview(initialScene: PrScene) {
  const openPr = planVisit(
    "open-pr",
    { outcome: "success", produced: { pr_url: PR_URL } },
    { id: "visit-open-pr-1", iteration: 1 },
  );
  const firstAwait = planVisit("await-pr", null, {
    id: "visit-await-pr-1",
    iteration: 1,
  });
  const firstReport = await judgeParkedAwaitPr(
    [openPr, firstAwait],
    initialScene,
  );

  return [
    openPr,
    planVisit("await-pr", firstReport, {
      id: "visit-await-pr-1",
      iteration: 1,
    }),
    planVisit(
      "fix-review",
      { outcome: "changes_requested", produced: { thread_replies: "[]" } },
      { id: "visit-fix-review-1", iteration: 1 },
    ),
    planVisit(
      "reply-threads",
      { outcome: "success" },
      { id: "visit-reply-threads-1", iteration: 1 },
    ),
    planVisit("await-pr", null, { id: "visit-await-pr-2", iteration: 2 }),
  ];
}

async function judgeParkedAwaitPr(
  visits: VisitView[],
  prScene: PrScene,
): Promise<NonNullable<VisitView["report"]>> {
  const line = loadImplementationLoop();
  const recorded = recordedPlanFloor({
    runs: [loopRun()],
    visits: { "run-loop": visits },
    lineNodes: line.nodes.map((node) => node.id),
    lineEdges: line.edges.map(({ from, to, on }) => ({ from, to, on })),
  });
  const prDeps = prDepsOf(prScene);
  const parked = visits.at(-1);

  enforceTrue(parked !== undefined, Error, "No parked await-pr visit");

  await floorCiWaitSweep({
    floor: recorded.floor,
    judge: async () => null,
    judgePr: (slice) => prReportForRun(slice, prDeps),
    judgeMerge: async () => null,
    prState: async () => "open",
  });

  return reportedAwaitPr(recorded.requests, parked.id);
}

function loadImplementationLoop(): ImplementationLoopDoc["line"] {
  const repoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../..",
  );
  const raw = readFileSync(
    path.join(
      repoRoot,
      "libs/assembly-lines/src/floor-pipelines/implementation-loop.yaml",
    ),
    "utf8",
  );

  return (parse(raw) as ImplementationLoopDoc).line;
}

function loopRun() {
  return planRun({
    id: "run-loop",
    lineId: "implementation-loop",
    repo: FLOOR_REPO,
    startItems: {
      repo: { kind: "git", ref: `${FLOOR_REPO}@${BRANCH}`, by: "lore" },
      task_id: { kind: "value", ref: "task-42", by: "lore" },
    },
  });
}

function prDepsOf(prScene: PrScene): PrReadyCheckDeps {
  return {
    listOpenLoopRuns: async () => [],
    listStationRuns: async () => [],
    listPrCommits: async () => [
      {
        sha: prScene.headSha,
        message: "feat: round",
        date: prScene.committedAt,
      },
    ],
    hasCiHistory: async () => true,
    prMergeable: async () => true,
    prMergeState: async () => "clean",
    prBehindBy: async () => 0,
    prDraft: async () => false,
    listChecks: async () => [
      { name: "test", status: "completed", conclusion: "success" },
      {
        id: 7,
        name: "lore/code-review",
        status: "completed",
        conclusion: "neutral",
      },
    ],
    failedJob: async () => null,
    listReviewThreads: async () => [],
    countOpenReviewRuns: async () => 0,
    loreReviewFeedback: async () =>
      "Blocking: PR description does not record a manual Refine check.",
    ...(prScene.peopleThreads
      ? { prPeopleThreads: prScene.peopleThreads }
      : {}),
    ...(prScene.peopleReviews
      ? { prPeopleReviews: prScene.peopleReviews }
      : {}),
    now: () => NOW,
    filesChangedSince: async () => [],
    replyToReviewComment: async () => {},
    resolveReviewThread: async () => {},
    report: async () => {},
  };
}

function reportedAwaitPr(
  requests: Array<{ method: string; path: string; body: unknown }>,
  visitId: string,
): NonNullable<VisitView["report"]> {
  const posted = requests.find((req) => isVisitReport(req, visitId));

  enforceTrue(
    posted !== undefined,
    Error,
    `No station_run.reported event for ${visitId}`,
  );

  return (
    posted.body as { payload: { report: NonNullable<VisitView["report"]> } }
  ).payload.report;
}

function isVisitReport(
  req: { method: string; path: string; body: unknown },
  visitId: string,
): boolean {
  if (req.method !== "POST" || req.path !== "/events") {
    return false;
  }

  return (
    (req.body as { payload?: { visitId?: string } }).payload?.visitId ===
    visitId
  );
}
