import { describe, expect, it } from "vitest";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { ParkedTarget } from "@re-cinq/lore-shared/project/assembly-runs/parked-node.js";
import {
  floorJudges,
  openReviewRunCounter,
  prReadyCheckSweep,
  type PrReadyCheckDeps,
} from "./pr-ready-check.js";

import type { RunGraph } from "@re-cinq/lore-shared/project/assembly-runs/run-graph.js";

const graph: RunGraph = {
  name: "implementation-loop",
  entry: "implement",
  exit: "done",
  nodes: [
    {
      id: "implement",
      type: "agent",
      station: "agent",
      station_inherited: true,
    },
    {
      id: "await-ci",
      type: "ci_check",
      station: "ci-check",
      station_inherited: true,
    },
    {
      id: "await-pr",
      type: "pr_review",
      station: "pr-review",
      station_inherited: true,
    },
  ],
  edges: [],
};

const redCheck = {
  name: "lint",
  status: "completed",
  conclusion: "failure",
  output: { title: "3 problems", summary: "no-unused-vars" },
};

const pendingCheck = {
  name: "test",
  status: "in_progress",
  conclusion: null,
};

const parkedAtCi = [
  { nodeId: "implement", iteration: 1, outcome: "success" },
  { nodeId: "await-ci", iteration: 1, outcome: null },
];

function deps(overrides: Partial<PrReadyCheckDeps> = {}) {
  const reported: Array<{
    target: ParkedTarget;
    outcome: string;
    args?: Record<string, unknown>;
  }> = [];
  const base: PrReadyCheckDeps = {
    listOpenLoopRuns: async () => [
      {
        id: "run-1",
        blueprintName: "implementation-loop",
        repo: "acme/widgets",
        status: "running",
        args: { pr_number: 12 },
        graph,
      },
    ],
    listStationRuns: async () => [
      { nodeId: "implement", iteration: 1, outcome: "success" },
      { nodeId: "await-pr", iteration: 1, outcome: null },
    ],
    listPrCommits: async () => [
      {
        sha: "deadbeef",
        message: "feat: a round",
        date: "2026-09-09T10:00:00Z",
      },
    ],
    hasCiHistory: async () => true,
    prMergeable: async () => true,
    prMergeState: async () => "clean",
    listChecks: async () => [
      { name: "test", status: "completed", conclusion: "success" },
    ],
    failedJob: async () => null,
    listReviewThreads: async () => [],
    countOpenReviewRuns: async () => 0,
    loreReviewFeedback: async () => "",
    filesChangedSince: async () => [],
    replyToReviewComment: async () => {},
    resolveReviewThread: async () => {},
    report: async (target, outcome, args) => {
      reported.push({ target, outcome, ...(args ? { args } : {}) });
    },
  };

  return { deps: { ...base, ...overrides }, reported };
}

describe("prReadyCheckSweep", () => {
  it("keeps a green thread-clean parked run waiting for the merge", async () => {
    const d = deps();

    const summary = await prReadyCheckSweep(d.deps);

    expect({ reported: d.reported, summary }).toEqual({
      reported: [],
      summary: "checked 1, resumed 0, blocked 0, waiting 1",
    });
  });

  it("resumes with changes_requested when CI is red", async () => {
    const d = deps({ listChecks: async () => [redCheck] });

    await prReadyCheckSweep(d.deps);

    expect(d.reported).toEqual([
      {
        target: { lineId: "run-1", nodeId: "await-pr", iteration: 1 },
        outcome: "changes_requested",
        args: {
          reason: "ci_red",
          ci_feedback_sha: "deadbeef",
          ci_failed_checks: "lint",
          ci_failure_summary:
            "### lint (failure)\n\n3 problems\n\nno-unused-vars",
        },
      },
    ]);
  });

  it("reports nothing while CI is pending", async () => {
    const d = deps({ listChecks: async () => [pendingCheck] });

    const summary = await prReadyCheckSweep(d.deps);

    expect(d.reported).toEqual([]);
    expect(summary).toBe("checked 1, resumed 0, blocked 0, waiting 1");
  });

  it("reports nothing when a CI-running repo has no checks yet for the head sha", async () => {
    const d = deps({
      listChecks: async () => [],
      hasCiHistory: async () => true,
    });

    const summary = await prReadyCheckSweep(d.deps);

    expect(d.reported).toEqual([]);
    expect(summary).toBe("checked 1, resumed 0, blocked 0, waiting 1");
  });

  it("keeps a repo that runs no checks at all waiting for the merge", async () => {
    const d = deps({
      listChecks: async () => [],
      hasCiHistory: async () => false,
    });

    const summary = await prReadyCheckSweep(d.deps);

    expect({ reported: d.reported, summary }).toEqual({
      reported: [],
      summary: "checked 1, resumed 0, blocked 0, waiting 1",
    });
  });

  it("waits on unresolved threads while a review-family run is open", async () => {
    const d = deps({
      listReviewThreads: async () => [
        { id: "PRRT_1", isResolved: false, isOutdated: false, comments: [] },
      ],
      countOpenReviewRuns: async () => 1,
    });

    await prReadyCheckSweep(d.deps);

    expect(d.reported).toEqual([]);
  });

  it("skips a run that is not parked at a pr_review node", async () => {
    const d = deps({
      listStationRuns: async () => [
        { nodeId: "implement", iteration: 1, outcome: null },
      ],
    });

    const summary = await prReadyCheckSweep(d.deps);

    expect(d.reported).toEqual([]);
    expect(summary).toBe("checked 1, resumed 0, blocked 0, waiting 0");
  });

  it("skips a parked run whose args carry no pr_number", async () => {
    const d = deps({
      listOpenLoopRuns: async () => [
        {
          id: "run-1",
          blueprintName: "implementation-loop",
          repo: "acme/widgets",
          status: "running",
          args: {},
          graph,
        },
      ],
    });

    await prReadyCheckSweep(d.deps);

    expect(d.reported).toEqual([]);
  });

  it("keeps sweeping and reports the red run when another run's PR read throws", async () => {
    const d = deps({
      listOpenLoopRuns: async () => [
        {
          id: "run-err",
          blueprintName: "implementation-loop",
          repo: "acme/widgets",
          status: "running",
          args: { pr_number: 1 },
          graph,
        },
        {
          id: "run-ok",
          blueprintName: "implementation-loop",
          repo: "acme/widgets",
          status: "running",
          args: { pr_number: 2 },
          graph,
        },
      ],
      listPrCommits: async (_repo, number) => {
        enforceTrue(number !== 1, Error, "boom");

        return [
          {
            sha: "cafebabe",
            message: "feat: ok",
            date: "2026-09-09T10:00:00Z",
          },
        ];
      },
      listChecks: async () => [redCheck],
    });

    const summary = await prReadyCheckSweep(d.deps);

    expect(d.reported).toMatchObject([
      {
        target: { lineId: "run-ok", nodeId: "await-pr", iteration: 1 },
        outcome: "changes_requested",
        args: { reason: "ci_red", ci_feedback_sha: "cafebabe" },
      },
    ]);
    expect(summary).toBe(
      "checked 2, resumed 0, blocked 1, waiting 0, errors 1",
    );
  });

  it("counts a parked run with no judgeable commit as waiting, not as an error", async () => {
    const d = deps({ listPrCommits: async () => [] });

    const summary = await prReadyCheckSweep(d.deps);

    expect(d.reported).toEqual([]);
    expect(summary).toBe("checked 1, resumed 0, blocked 0, waiting 1");
  });

  it("resumes an await-ci park with success when the judged sha is green", async () => {
    const d = deps({ listStationRuns: async () => parkedAtCi });

    await prReadyCheckSweep(d.deps);

    expect(d.reported).toEqual([
      {
        target: { lineId: "run-1", nodeId: "await-ci", iteration: 1 },
        outcome: "success",
        args: {},
      },
    ]);
  });

  it("sends a red round back with the failed check names and the sha they were read from", async () => {
    const d = deps({
      listStationRuns: async () => parkedAtCi,
      listChecks: async () => [redCheck],
    });

    await prReadyCheckSweep(d.deps);

    expect(d.reported).toEqual([
      {
        target: { lineId: "run-1", nodeId: "await-ci", iteration: 1 },
        outcome: "changes_requested",
        args: {
          reason: "ci_red",
          ci_feedback_sha: "deadbeef",
          ci_failed_checks: "lint",
          ci_failure_summary:
            "### lint (failure)\n\n3 problems\n\nno-unused-vars",
        },
      },
    ]);
  });

  it("fails an await-ci park whose red sha was already reported, rather than looping on it", async () => {
    const d = deps({
      listOpenLoopRuns: async () => [
        {
          id: "run-1",
          blueprintName: "implementation-loop",
          repo: "acme/widgets",
          status: "running",
          args: { pr_number: 12, ci_feedback_sha: "deadbeef" },
          graph,
        },
      ],
      listStationRuns: async () => parkedAtCi,
      listChecks: async () => [redCheck],
    });

    await prReadyCheckSweep(d.deps);

    expect(d.reported[0]).toMatchObject({
      outcome: "failed",
      args: { reason: "ci_red_unchanged" },
    });
  });

  it("resumes a gap-fill run parked at await-ci when its build is green, not only implementation-loop runs", async () => {
    const d = deps({
      listOpenLoopRuns: async () => [
        {
          id: "run-2",
          blueprintName: "gap-fill",
          repo: "acme/widgets",
          status: "running",
          args: { pr_number: 12 },
          graph: { ...graph, name: "gap-fill" },
        },
      ],
      listStationRuns: async () => parkedAtCi,
    });

    await prReadyCheckSweep(d.deps);

    expect(d.reported).toEqual([
      {
        target: { lineId: "run-2", nodeId: "await-ci", iteration: 1 },
        outcome: "success",
        args: {},
      },
    ]);
  });

  it("leaves a pr_review park of any line but implementation-loop to whatever resumes it", async () => {
    const d = deps({
      listOpenLoopRuns: async () => [
        {
          id: "run-3",
          blueprintName: "gap-fill",
          repo: "acme/widgets",
          status: "running",
          args: { pr_number: 12 },
          graph: { ...graph, name: "gap-fill" },
        },
      ],
    });

    const summary = await prReadyCheckSweep(d.deps);

    expect({ reported: d.reported, summary }).toEqual({
      reported: [],
      summary: "checked 1, resumed 0, blocked 0, waiting 0",
    });
  });

  it("ignores Lore's own check when judging a round, so a draft never waits on its review", async () => {
    const d = deps({
      listStationRuns: async () => parkedAtCi,
      listChecks: async () => [
        { name: "test", status: "completed", conclusion: "success" },
        { name: "lore/code-review", status: "in_progress", conclusion: null },
      ],
    });

    await prReadyCheckSweep(d.deps);

    expect(d.reported).toMatchObject([{ outcome: "success" }]);
  });

  it("keeps a green await-pr run waiting for the merge when its only unfinished check is the loop's own lore/implementation-loop", async () => {
    const d = deps({
      listChecks: async () => [
        { name: "test", status: "completed", conclusion: "success" },
        {
          name: "lore/implementation-loop",
          status: "in_progress",
          conclusion: null,
        },
      ],
    });

    const summary = await prReadyCheckSweep(d.deps);

    expect({ reported: d.reported, summary }).toEqual({
      reported: [],
      summary: "checked 1, resumed 0, blocked 0, waiting 1",
    });
  });

  it("sends a conflicted pull request back to a round instead of waiting on a build GitHub will never run", async () => {
    const d = deps({
      listStationRuns: async () => parkedAtCi,
      prMergeable: async () => false,
      listChecks: async () => [],
    });

    await prReadyCheckSweep(d.deps);

    expect(d.reported[0]).toMatchObject({
      target: { nodeId: "await-ci" },
      outcome: "changes_requested",
      args: { reason: "pr_conflicting" },
    });
  });

  it("reports pr_behind for a green, reviewed pull request whose branch is 3 commits behind main", async () => {
    const d = deps({
      listChecks: async () => [
        { name: "test", status: "completed", conclusion: "success" },
        {
          name: "lore/code-review",
          status: "completed",
          conclusion: "success",
        },
      ],
      prBehindBy: async () => 3,
    });

    await prReadyCheckSweep(d.deps);

    expect(d.reported[0]).toMatchObject({
      target: { nodeId: "await-pr" },
      outcome: "changes_requested",
      args: { reason: "pr_behind" },
    });
  });

  it("reports review_changes_requested_by_people for a person's thread last commented 10 minutes ago", async () => {
    const d = deps({
      listChecks: async () => [
        { name: "test", status: "completed", conclusion: "success" },
        {
          name: "lore/code-review",
          status: "completed",
          conclusion: "success",
        },
      ],
      prPeopleThreads: async () => [
        {
          threadId: "PRRT_1",
          commentId: 7,
          lastCommentId: 7,
          path: "src/a.ts",
          line: 3,
          comments: [{ author: "alice", body: "Please rename this." }],
          lastCommentAt: "2026-12-01T11:50:00Z",
        },
      ],
      now: () => "2026-12-01T12:00:00Z",
    });

    await prReadyCheckSweep(d.deps);

    expect(d.reported[0]).toMatchObject({
      target: { nodeId: "await-pr" },
      outcome: "changes_requested",
      args: { reason: "review_changes_requested_by_people" },
    });
  });

  it("hands alice's thread on src/a.ts:12 to the fix as people_threads with its ids and comments", async () => {
    const d = deps({
      listChecks: async () => [
        { name: "test", status: "completed", conclusion: "success" },
        {
          name: "lore/code-review",
          status: "completed",
          conclusion: "success",
        },
      ],
      prPeopleThreads: async () => [
        {
          threadId: "PRRT_9",
          commentId: 41,
          lastCommentId: 41,
          path: "src/a.ts",
          line: 12,
          comments: [{ author: "alice", body: "Rename this to totalCost." }],
          lastCommentAt: "2026-12-01T11:50:00Z",
        },
      ],
      now: () => "2026-12-01T12:00:00Z",
    });

    await prReadyCheckSweep(d.deps);

    expect(JSON.parse(String(d.reported[0]?.args?.people_threads))).toEqual([
      {
        threadId: "PRRT_9",
        commentId: 41,
        lastCommentId: 41,
        path: "src/a.ts",
        line: 12,
        comments: [{ author: "alice", body: "Rename this to totalCost." }],
      },
    ]);
  });

  it("hands alice's request for changes in the review body to the fix as people_reviews", async () => {
    const peopleReviews = [
      {
        reviewId: 900,
        author: "alice",
        body: "Please split this function.",
        submittedAt: "2026-12-01T11:50:00Z",
      },
    ];
    const d = deps({
      listChecks: async () => [
        { name: "test", status: "completed", conclusion: "success" },
        {
          name: "lore/code-review",
          status: "completed",
          conclusion: "success",
        },
      ],
      prPeopleThreads: async () => [],
      prPeopleReviews: async () => peopleReviews,
      now: () => "2026-12-01T12:00:00Z",
    });

    await prReadyCheckSweep(d.deps);

    expect({
      reason: d.reported[0]?.args?.reason,
      peopleReviews: JSON.parse(String(d.reported[0]?.args?.people_reviews)),
    }).toEqual({
      reason: "review_changes_requested_by_people",
      peopleReviews,
    });
  });

  it("keeps a draft pull request with red CI waiting instead of sending it to the fix", async () => {
    const d = deps({
      listChecks: async () => [redCheck],
      prDraft: async () => true,
    });

    const summary = await prReadyCheckSweep(d.deps);

    expect({ reported: d.reported, summary }).toEqual({
      reported: [],
      summary: "checked 1, resumed 0, blocked 0, waiting 1",
    });
  });

  it("waits on an await-ci park whose head moved to a commit CI skipped", async () => {
    const d = deps({
      listStationRuns: async () => parkedAtCi,
      listPrCommits: async () => [
        {
          sha: "deadbeef",
          message: "feat: a round",
          date: "2026-09-09T10:00:00Z",
        },
        {
          sha: "f0rmatted",
          message: "style: prettier [skip ci]",
          date: "2026-09-09T10:05:00Z",
        },
      ],
      listChecks: async (_repo, ref) =>
        ref === "deadbeef"
          ? [{ name: "test", status: "in_progress", conclusion: null }]
          : [],
    });

    const summary = await prReadyCheckSweep(d.deps);

    expect(d.reported).toEqual([]);
    expect(summary).toBe("checked 1, resumed 0, blocked 0, waiting 1");
  });
});

describe("Lore's own review on the head of a settled pull request", () => {
  it("resumes changes_requested with Lore's findings and the sha they judged when Lore's review asked for changes", async () => {
    const d = deps({
      listChecks: async () => [
        { name: "test", status: "completed", conclusion: "success" },
        {
          id: 7,
          name: "lore/code-review",
          status: "completed",
          conclusion: "neutral",
        },
      ],
      loreReviewFeedback: async () => "src/a.ts:4: the null check is inverted",
    });

    await prReadyCheckSweep(d.deps);

    expect(d.reported).toEqual([
      {
        target: { lineId: "run-1", nodeId: "await-pr", iteration: 1 },
        outcome: "changes_requested",
        args: {
          reason: "review_changes_requested",
          review_feedback_sha: "deadbeef",
          review_feedback: "src/a.ts:4: the null check is inverted",
        },
      },
    ]);
  });
});

describe("a red verdict on an Actions job", () => {
  it("adds the failed step and what it printed when the job's check reported nothing", async () => {
    const d = deps({
      listStationRuns: async () => parkedAtCi,
      listChecks: async () => [
        {
          id: 102930584180,
          app: "github-actions",
          name: "build-test",
          status: "completed",
          conclusion: "failure",
          output: { title: null, summary: null },
        },
      ],
      failedJob: async (_repo, jobId) =>
        jobId === 102930584180
          ? {
              annotations: [],
              steps: ["Lint (--max-warnings 0)"],
              tail: ['6:1  error  Status "shipped" does not match'],
            }
          : null,
    });

    await prReadyCheckSweep(d.deps);

    expect(d.reported).toEqual([
      {
        target: { lineId: "run-1", nodeId: "await-ci", iteration: 1 },
        outcome: "changes_requested",
        args: {
          reason: "ci_red",
          ci_feedback_sha: "deadbeef",
          ci_failed_checks: "build-test",
          ci_failure_summary:
            '### build-test (failure)\n\nFailed step: Lint (--max-warnings 0)\n\n6:1  error  Status "shipped" does not match',
        },
      },
    ]);
  });
});

describe("a red end-of-line verdict on an Actions job", () => {
  it("hands fix-ci the failed step and what it printed when the job's check reported nothing", async () => {
    const d = deps({
      listChecks: async () => [
        {
          id: 102930584180,
          app: "github-actions",
          name: "build-test",
          status: "completed",
          conclusion: "failure",
          output: { title: null, summary: null },
        },
      ],
      failedJob: async () => ({
        annotations: [],
        steps: ["Lint (--max-warnings 0)"],
        tail: ['6:1  error  Status "shipped" does not match'],
      }),
    });

    await prReadyCheckSweep(d.deps);

    expect(d.reported).toEqual([
      {
        target: { lineId: "run-1", nodeId: "await-pr", iteration: 1 },
        outcome: "changes_requested",
        args: {
          reason: "ci_red",
          ci_feedback_sha: "deadbeef",
          ci_failed_checks: "build-test",
          ci_failure_summary:
            '### build-test (failure)\n\nFailed step: Lint (--max-warnings 0)\n\n6:1  error  Status "shipped" does not match',
        },
      },
    ]);
  });
});

describe("openReviewRunCounter", () => {
  const counter = (localRuns: number, floorRuns: number) =>
    openReviewRunCounter(
      () => ({
        assemblyRuns: {
          listSummaries: () =>
            Promise.resolve(Array.from({ length: localRuns }, () => ({}))),
        },
      }),
      () => Promise.resolve(floorRuns),
    );

  it("counts 1 for a pull request whose only open review runs on the floor", async () => {
    expect(await counter(0, 1)("re-cinq/lore", 412)).toBe(1);
  });

  it("counts 3 for 1 open run in Postgres and 2 on the floor", async () => {
    expect(await counter(1, 2)("re-cinq/lore", 412)).toBe(3);
  });

  it("counts 0 when neither holds an open review", async () => {
    expect(await counter(0, 0)("re-cinq/lore", 412)).toBe(0);
  });
});

describe("prReadyCheckSweep on review threads a later commit answered", () => {
  const findingOn = (
    path: string,
    author: string,
  ): Awaited<ReturnType<PrReadyCheckDeps["listReviewThreads"]>>[number] => ({
    id: "PRRT_1",
    isResolved: false,
    isOutdated: false,
    path,
    comments: [{ databaseId: 7, author, commitSha: "c0ffee" }],
  });

  function threadDeps(
    thread: ReturnType<typeof findingOn>,
    changedSinceFinding: string[] | null,
  ) {
    const replies: Array<[string, number, number, string]> = [];
    const resolved: string[] = [];
    const d = deps({
      listReviewThreads: async () => [thread],
      filesChangedSince: async (_repo, base, head) =>
        base === "c0ffee" && head === "deadbeef" ? changedSinceFinding : [],
      replyToReviewComment: async (repo, number, commentId, body) => {
        replies.push([repo, number, commentId, body]);
      },
      resolveReviewThread: async (_repo, threadId) => {
        resolved.push(threadId);
      },
    });

    return { ...d, replies, resolved };
  }

  it("resolves the lore-reviewer thread on src/a.ts once a commit after it changed src/a.ts and keeps the run waiting for the merge", async () => {
    const d = threadDeps(findingOn("src/a.ts", "lore-reviewer"), ["src/a.ts"]);

    await prReadyCheckSweep(d.deps);

    expect({
      resolved: d.resolved,
      replies: d.replies,
      outcomes: d.reported.map((r) => r.outcome),
    }).toEqual({
      resolved: ["PRRT_1"],
      replies: [
        [
          "acme/widgets",
          12,
          7,
          "Answered by deadbeef, which changed src/a.ts after this finding.",
        ],
      ],
      outcomes: [],
    });
  });

  it("leaves the lore-reviewer thread on src/a.ts open and keeps the run waiting for the merge when the commits after it changed only src/b.ts", async () => {
    const d = threadDeps(findingOn("src/a.ts", "lore-reviewer"), ["src/b.ts"]);

    const summary = await prReadyCheckSweep(d.deps);

    expect({
      resolved: d.resolved,
      replies: d.replies,
      reported: d.reported,
      summary,
    }).toEqual({
      resolved: [],
      replies: [],
      reported: [],
      summary: "checked 1, resumed 0, blocked 0, waiting 1",
    });
  });

  it("leaves a person's thread on src/a.ts open even when a later commit changed src/a.ts", async () => {
    const d = threadDeps(findingOn("src/a.ts", "gedaiu"), ["src/a.ts"]);

    const summary = await prReadyCheckSweep(d.deps);

    expect({
      resolved: d.resolved,
      replies: d.replies,
      reported: d.reported,
      summary,
    }).toEqual({
      resolved: [],
      replies: [],
      reported: [],
      summary: "checked 1, resumed 0, blocked 0, waiting 1",
    });
  });

  it("leaves the lore-reviewer thread on src/a.ts open when GitHub cannot compare the commits", async () => {
    const d = threadDeps(findingOn("src/a.ts", "lore-reviewer"), null);

    const summary = await prReadyCheckSweep(d.deps);

    expect({
      resolved: d.resolved,
      replies: d.replies,
      reported: d.reported,
      summary,
    }).toEqual({
      resolved: [],
      replies: [],
      reported: [],
      summary: "checked 1, resumed 0, blocked 0, waiting 1",
    });
  });

  it("does not reply to or resolve an outdated lore-reviewer thread even when a later commit changed its file", async () => {
    const d = threadDeps(
      { ...findingOn("src/a.ts", "lore-reviewer"), isOutdated: true },
      ["src/a.ts"],
    );

    await prReadyCheckSweep(d.deps);

    expect({ resolved: d.resolved, replies: d.replies }).toEqual({
      resolved: [],
      replies: [],
    });
  });

  it("leaves a lore-reviewer thread that is on no file open even when a later commit changed files", async () => {
    const d = threadDeps(
      { ...findingOn("src/a.ts", "lore-reviewer"), path: null },
      ["src/a.ts"],
    );

    const summary = await prReadyCheckSweep(d.deps);

    expect({
      resolved: d.resolved,
      replies: d.replies,
      reported: d.reported,
      summary,
    }).toEqual({
      resolved: [],
      replies: [],
      reported: [],
      summary: "checked 1, resumed 0, blocked 0, waiting 1",
    });
  });
});

describe("one sweep's auto-merge judges", () => {
  const mergeRun = (prNumber: number) => ({
    id: `run-${prNumber}`,
    blueprintName: "auto-merge",
    repo: "re-cinq/bowman-ui",
    status: "running",
    args: { pr_number: prNumber },
    graph: null,
  });

  function sweepOnMain() {
    const rulesAsked: string[] = [];
    const greenChecks = ["build", "lore/code-review"].map((name, id) => ({
      id,
      name,
      status: "completed",
      conclusion: "success",
    }));
    const deps = {
      listPrCommits: async () => [{ sha: "0a88293", message: "fix" }],
      listChecks: async () => greenChecks,
      hasCiHistory: async () => true,
      listReviewThreads: async () => [],
      countOpenReviewRuns: async () => 0,
    } as unknown as PrReadyCheckDeps;
    const project = {
      pulls: {
        get: async (number: number) => ({
          number,
          branch: `fix/${number}`,
          baseBranch: "main",
          createdAt: "2026-11-16T12:42:04Z",
          mergeable: true,
        }),
        getBranchRule: async (branch: string) => {
          rulesAsked.push(branch);

          return { requiredApprovals: 0, requiresUpToDate: true };
        },
      },
      settings: { rawSettings: async () => ({}) },
      repo: { branchBehindBy: async () => 2 },
    };

    return {
      rulesAsked,
      judges: floorJudges(deps, async () => project as never),
    };
  }

  it("reads the rule of main once for two judged runs in one sweep", async () => {
    const { judges, rulesAsked } = sweepOnMain();
    const reports = [
      await judges.judgeMerge(mergeRun(423) as never),
      await judges.judgeMerge(mergeRun(424) as never),
    ];

    expect({ reports, rulesAsked }).toEqual({
      reports: [
        { outcome: "success", args: {} },
        { outcome: "success", args: {} },
      ],
      rulesAsked: ["main"],
    });
  });
});
