import { describe, expect, it } from "vitest";
import type { FloorClient } from "@re-cinq/floor-client";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import type { Report, Tools } from "@re-cinq/floor-station";
import type { LoopRunClosedDeps } from "@re-cinq/lore-shared/backlog/loop-run-closed.js";
import {
  planRun,
  planVisit,
  recordedPlanFloor,
} from "@re-cinq/lore-shared/floor/recorded-plan-floor.js";
import {
  closedLoopRunOf,
  floorInfraFailures,
  settlingLoopTickets,
  type FloorLoopRun,
} from "./loop-closed.js";
import { runCoordinates } from "../../test-helpers/brief.fixtures.js";

const TOOLS: Tools = {
  read: () => Promise.resolve(Buffer.from("")),
  produce: () => Promise.resolve(),
  modelCall: () => Promise.resolve(),
  start: () => Promise.reject(new Error("unexpected start")),
  signal: new AbortController().signal,
};

const NEXT: Report = { outcome: "success" };
const SUCCESS = { outcome: "success" };
const PR_URL = "https://github.com/acme/widgets/pull/12";
const OPENED = planVisit("open-pr", {
  outcome: "success",
  produced: { pr_url: PR_URL },
});
const UNCLAIMED = planVisit("dod", {
  outcome: "failed",
  error: "unclaimed: no worker offers agent",
});

function loopRun(overrides: Parameters<typeof planRun>[0] = {}) {
  return planRun({
    id: "run-1",
    lineId: "implementation-loop",
    repo: "github.com/acme/widgets",
    subjectKey: "backlog:tickets",
    startItems: {
      repo: {
        kind: "git",
        ref: "github.com/acme/widgets@lore/implementation-loop/issue-7",
        by: "lore",
      },
      task_id: { kind: "value", ref: "task-1", by: "lore" },
    },
    outcome: "success",
    finishedAt: "2026-10-01T10:00:00.000Z",
    ...overrides,
  });
}

describe("closedLoopRunOf", () => {
  it("reads run-1 as the loop run of acme/widgets for task-1 on its ticket branch, with the pull request open-pr produced", () => {
    const { run } = closedLoopRunOf(loopRun(), [OPENED]);

    expect(run).toMatchObject({
      id: "run-1",
      repo: "acme/widgets",
      blueprintName: "implementation-loop",
      taskId: "task-1",
      branch: "lore/implementation-loop/issue-7",
      args: { pr_url: PR_URL, pr_number: 12 },
    });
  });

  it.each(["tickets", "ticket-7"])(
    "reads a run keyed on backlog %s as a backlog ticket's",
    (backlog) => {
      const { run } = closedLoopRunOf(
        loopRun({
          startItems: {
            ...loopRun().startItems,
            backlog: { kind: "value", ref: backlog, by: "lore" },
          },
        }),
        [OPENED],
      );

      expect(run.source).toBe("backlog");
    },
  );

  it("reads a run keyed on spec-task-5e7c01d7 as a plan's task", () => {
    const { run } = closedLoopRunOf(
      loopRun({
        startItems: {
          ...loopRun().startItems,
          backlog: { kind: "value", ref: "spec-task-5e7c01d7", by: "lore" },
        },
      }),
      [OPENED],
    );

    expect(run.source).toBe("plan");
  });

  it("reads a run settled as success as completed, ending on a done visit after its last real one", () => {
    const settled = closedLoopRunOf(loopRun(), [
      OPENED,
      planVisit("await-pr", SUCCESS),
    ]);

    expect(settled.outcome).toBe("completed");
    expect(settled.visits.map((visit) => visit.nodeId)).toEqual([
      "open-pr",
      "await-pr",
      "done",
    ]);
  });

  it("keeps iteration_max as the outcome of a run that spent a retry budget, with no done visit", () => {
    const settled = closedLoopRunOf(loopRun({ outcome: "iteration_max" }), [
      UNCLAIMED,
    ]);

    expect(settled.outcome).toBe("iteration_max");
    expect(settled.visits.map((visit) => visit.nodeId)).toEqual(["dod"]);
  });

  it("writes a dod_resolved value as the already-resolved failure detail", () => {
    const { visits } = closedLoopRunOf(loopRun(), [
      planVisit("dod", {
        outcome: "changes_requested",
        produced: { dod_resolved: "merged in #2064" },
      }),
    ]);

    expect(visits[0].failureDetail).toBe("already resolved: merged in #2064");
  });

  it("reads one dod visit that ended changes_requested with dod_blocked as a completed run of dod then done, keeping its verdict", () => {
    const settled = closedLoopRunOf(loopRun(), [
      planVisit("dod", {
        outcome: "changes_requested",
        produced: { dod_blocked: "no observable claim" },
      }),
    ]);

    expect(settled).toMatchObject({
      outcome: "completed",
      visits: [
        {
          nodeId: "dod",
          outcome: "changes_requested",
          failureDetail: "no observable claim",
          failureClass: null,
        },
        { nodeId: "done", outcome: "success" },
      ],
    });
  });

  it.each([
    [{ dod_blocked: "which page?" }, "which page?"],
    [{ dod_resolved: "merged in #2064" }, "already resolved: merged in #2064"],
  ])(
    "takes %o over the error exit code 1 of the same visit, as %s",
    (produced, failureDetail) => {
      const { visits } = closedLoopRunOf(loopRun(), [
        planVisit("dod", {
          outcome: "changes_requested",
          produced,
          error: "exit code 1",
        }),
      ]);

      expect(visits[0].failureDetail).toBe(failureDetail);
    },
  );

  it("takes a visit's own blocked line as its failure detail, and its error when it reported none", () => {
    const { visits } = closedLoopRunOf(loopRun({ outcome: "failed" }), [
      planVisit("dod", {
        outcome: "changes_requested",
        produced: { dod_blocked: "no observable claim" },
      }),
      planVisit("tdd-round", { outcome: "failed", error: "exit code 1" }),
    ]);

    expect(visits.map((visit) => visit.failureDetail)).toEqual([
      "no observable claim",
      "exit code 1",
    ]);
  });

  it("classes the floor's unclaimed error as unclaimed and an OOMKilled pod as infra", () => {
    const { visits } = closedLoopRunOf(loopRun({ outcome: "failed" }), [
      UNCLAIMED,
      planVisit("tdd-round", { outcome: "failed", error: "pod OOMKilled" }),
    ]);

    expect(visits.map((visit) => visit.failureClass)).toEqual([
      "unclaimed",
      "infra",
    ]);
  });
});

function infraFloorOf(floor: FloorClient) {
  return {
    runsOf: async (repo: string) => new FloorRuns(repo, floor),
    stationRuns: floor.stationRuns,
  };
}

describe("floorInfraFailures", () => {
  const SINCE = new Date("2026-10-01T00:00:00.000Z");
  const ASKED = {
    repo: "acme/widgets",
    branch: "lore/implementation-loop/issue-7",
    since: SINCE,
    excludeRunId: "run-now",
  };

  function floorHolding(runs: ReturnType<typeof loopRun>[]) {
    return recordedPlanFloor({
      runs,
      visits: Object.fromEntries(runs.map((run) => [run.id, [UNCLAIMED]])),
    }).floor;
  }

  it("counts one earlier run on the branch that ended unclaimed", async () => {
    const floor = floorHolding([
      loopRun({ id: "run-before", outcome: "iteration_max" }),
    ]);

    expect(await floorInfraFailures(infraFloorOf(floor), ASKED)).toBe(1);
  });

  it("leaves out the run that just closed, a run on another ticket's branch and a run from before the window", async () => {
    const floor = floorHolding([
      loopRun({ id: "run-now", outcome: "iteration_max" }),
      loopRun({
        id: "run-other",
        outcome: "iteration_max",
        startItems: {
          repo: {
            kind: "git",
            ref: "github.com/acme/widgets@lore/implementation-loop/issue-9",
            by: "lore",
          },
        },
      }),
      loopRun({
        id: "run-old",
        outcome: "iteration_max",
        createdAt: "2026-09-29T09:00:00.000Z",
      }),
    ]);

    expect(await floorInfraFailures(infraFloorOf(floor), ASKED)).toBe(0);
  });
});

describe("settlingLoopTickets", () => {
  function scene(
    run: ReturnType<typeof loopRun> | null,
    visits = [OPENED],
    opts: { taskMerged?: boolean; priorInfraFailures?: number } = {},
  ) {
    const { taskMerged = false, priorInfraFailures = 0 } = opts;
    const steps: string[] = [];
    const comments: string[] = [];
    const closed = (settled: FloorLoopRun): LoopRunClosedDeps => ({
      getTaskIssueNumber: () => Promise.resolve(7),
      recordWhy: (taskId, why) => {
        steps.push(`why ${taskId}: ${why}`);

        return Promise.resolve();
      },
      listStationRuns: () => Promise.resolve(settled.visits),
      addLabel: (_repo, issue, label) => {
        steps.push(`label #${issue} ${label}`);

        return Promise.resolve();
      },
      comment: async (_repo, issue, body) => {
        steps.push(`comment #${issue}`);
        comments.push(body);
      },
      closeIssue: (_repo, issue) => {
        steps.push(`close #${issue}`);

        return Promise.resolve();
      },
      closePr: (_repo, pr) => {
        steps.push(`close pr ${pr}`);

        return Promise.resolve();
      },
      emitTick: (repo) => {
        steps.push(`tick ${repo}`);

        return Promise.resolve();
      },
      priorInfraFailures: () => Promise.resolve(priorInfraFailures),
      maxInfraDeferrals: 3,
    });
    const handle = settlingLoopTickets(
      {
        run: () => Promise.resolve(run),
        visits: () => Promise.resolve(visits),
        isTaskMerged: () => Promise.resolve(taskMerged),
        closed,
      },
      () => Promise.resolve(NEXT),
    );
    const settle = (lineId = "implementation-loop") =>
      handle(
        {
          visitId: "visit-1",
          ...runCoordinates,
          iteration: 1,
          needs: { run_id: "run-1", line_id: lineId, outcome: "success" },
        },
        TOOLS,
      );

    return { settle, steps, comments };
  }

  it("only re-arms the tick for acme/widgets when the run ended green on await-pr", async () => {
    const { settle, steps } = scene(loopRun(), [
      OPENED,
      planVisit("await-pr", SUCCESS),
    ]);

    await settle();

    expect(steps).toEqual(["tick acme/widgets"]);
  });

  it("labels issue 7 blocked and comments when await-pr ended on unresolved threads", async () => {
    const { settle, steps } = scene(loopRun(), [
      OPENED,
      planVisit("await-pr", { outcome: "failed" }),
    ]);

    await settle();

    expect(steps).toEqual([
      "why task-1: the pull request was not ready: review threads stayed unresolved after the address round-trip",
      "label #7 lore:blocked",
      "comment #7",
      "tick acme/widgets",
    ]);
  });

  it("closes issue 7 with a comment when the definition of done found it already resolved", async () => {
    const { settle, steps } = scene(loopRun(), [
      planVisit("dod", {
        outcome: "changes_requested",
        produced: { dod_resolved: "merged in #2064" },
      }),
    ]);

    await settle();

    expect(steps).toEqual(["comment #7", "close #7", "tick acme/widgets"]);
  });

  it("defers issue 7 with a comment and no label when no worker claimed the run", async () => {
    const { settle, steps } = scene(loopRun({ outcome: "iteration_max" }), [
      UNCLAIMED,
    ]);

    await settle();

    expect(steps).toEqual([
      "why task-1: the run ended iteration_max",
      "comment #7",
      "tick acme/widgets",
    ]);
  });

  it("settles no ticket for a run of another line", async () => {
    const { settle, steps } = scene(loopRun());

    expect(await settle("code-review")).toEqual(NEXT);
    expect(steps).toEqual([]);
  });

  it("settles no ticket when its task already merged by the merge-success path", async () => {
    const { settle, steps } = scene(
      loopRun(),
      [OPENED, planVisit("await-pr", { outcome: "failed" })],
      { taskMerged: true },
    );

    await settle();

    expect(steps).toEqual([]);
  });

  it("settles no ticket when the floor no longer has the run", async () => {
    const { settle, steps } = scene(null);

    await settle();

    expect(steps).toEqual([]);
  });

  it.each([
    'CreateContainerConfigError: secret "agent-token" not found',
    "BackoffLimitExceeded: Job has reached the specified backoff limit",
  ])(
    "defers issue 7 without lore:blocked for re-queue on the next tick when a visit fails with %s below maxInfraDeferrals",
    async (error) => {
      const { settle, steps } = scene(
        loopRun({ outcome: "failed" }),
        [planVisit("dod", { outcome: "failed", error })],
        { priorInfraFailures: 1 },
      );

      await settle();

      expect(steps).toEqual([
        "why task-1: the run ended failed",
        "comment #7",
        "tick acme/widgets",
      ]);
    },
  );

  it("parks issue 7 with lore:blocked once CreateContainerConfigError reaches maxInfraDeferrals", async () => {
    const error = 'CreateContainerConfigError: secret "agent-token" not found';
    const { settle, steps } = scene(
      loopRun({ outcome: "failed" }),
      [planVisit("dod", { outcome: "failed", error })],
      { priorInfraFailures: 2 },
    );

    await settle();

    expect(steps).toEqual([
      "why task-1: the run ended failed — infrastructure failure 3 of 3 on this ticket within a day, so the loop stops deferring it",
      "label #7 lore:blocked",
      "comment #7",
      "tick acme/widgets",
    ]);
  });

  it("parks issue 7 with lore:blocked immediately without deferring on a validation failure", async () => {
    const error = "Validation failed: invalid schema";
    const { settle, steps } = scene(loopRun({ outcome: "failed" }), [
      planVisit("dod", { outcome: "failed", error }),
    ]);

    await settle();

    expect(steps).toEqual([
      "why task-1: the run ended failed",
      "label #7 lore:blocked",
      "comment #7",
      "tick acme/widgets",
    ]);
  });

  it("parks issue 7 with lore:blocked after one dod pod that ended changes_requested with dod_blocked and pushed nothing", async () => {
    const { settle, steps, comments } = scene(loopRun(), [
      planVisit("dod", {
        outcome: "changes_requested",
        produced: { dod_blocked: "no observable claim" },
      }),
    ]);

    await settle();

    expect(steps).toEqual([
      "why task-1: the definition-of-done step could not express this ticket as acceptance tests: no observable claim",
      "label #7 lore:blocked",
      "comment #7",
      "tick acme/widgets",
    ]);
    expect(comments).toEqual([expect.stringContaining("no observable claim")]);
    expect(comments[0]).not.toMatch(/pull\/\d+|pull request/i);
  });

  it.each([
    ["story_unclear", "found the ticket's story unclear"],
    ["rule_unclear", "found a rule the ticket depends on unclear"],
    ["decision_needed", "needs a decision before the ticket can be built"],
  ])(
    "parks issue 7 with lore:blocked after one dod pod that ended %s, commenting that the step %s: which page?",
    async (outcome, finding) => {
      const { settle, steps, comments } = scene(loopRun(), [
        planVisit("dod", {
          outcome,
          produced: { dod_blocked: "which page?" },
        }),
      ]);

      await settle();

      expect({ steps, comments }).toEqual({
        steps: [
          `why task-1: the definition-of-done step ${finding}: which page?`,
          "label #7 lore:blocked",
          "comment #7",
          "tick acme/widgets",
        ],
        comments: [expect.stringContaining(`${finding}: which page?`)],
      });
    },
  );

  it("closes issue 7 quoting merged in #2064 after one dod pod that ended changes_requested with dod_resolved and pushed nothing", async () => {
    const { settle, steps, comments } = scene(loopRun(), [
      planVisit("dod", {
        outcome: "changes_requested",
        produced: { dod_resolved: "merged in #2064" },
      }),
    ]);

    await settle();

    expect(steps).toEqual(["comment #7", "close #7", "tick acme/widgets"]);
    expect(comments).toEqual([expect.stringContaining("merged in #2064")]);
  });

  it.each([
    ["dod_blocked", "no observable claim"],
    ["dod_resolved", "merged in #2064"],
  ])(
    "keeps the %s reason %s on issue 7 with no pushed-nothing failure in its place",
    async (verdict, reason) => {
      const { settle, steps, comments } = scene(loopRun(), [
        planVisit("dod", {
          outcome: "changes_requested",
          produced: { [verdict]: reason },
        }),
      ]);

      await settle();

      expect([...steps, ...comments].join("\n")).not.toMatch(
        /pushed nothing|iteration_max/,
      );
    },
  );

  it("parks issue 7 with lore:blocked at iteration_max when dod claimed success and open-pr failed twice on the empty branch", async () => {
    const empty = {
      outcome: "failed",
      error:
        "the step before pushed nothing: lore/implementation-loop/issue-7 has no commits, so no pull request could be opened",
    };
    const { settle, steps } = scene(loopRun({ outcome: "iteration_max" }), [
      planVisit("dod", SUCCESS),
      planVisit("open-pr", empty, { iteration: 1 }),
      planVisit("open-pr", empty, { iteration: 2 }),
    ]);

    await settle();

    expect(steps).toEqual([
      "why task-1: the run ended iteration_max",
      "label #7 lore:blocked",
      "comment #7",
      "tick acme/widgets",
    ]);
  });
});

describe("closedLoopRunOf line version", () => {
  it("keeps line hash 0123456789abcdef of the floor run", () => {
    const { run } = closedLoopRunOf(loopRun({ lineHash: "0123456789abcdef" }), [
      OPENED,
    ]);

    expect(run.lineHash).toBe("0123456789abcdef");
  });
});
