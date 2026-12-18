import { describe, expect, it } from "vitest";
import {
  PLAN_BLOB_HASH,
  planRun,
  planVisit,
  recordedPlanFloor,
} from "../../outbound/floor/recorded-plan-floor.js";
import { FloorRuns } from "../../outbound/project/runs/runs.js";
import {
  openFloorTicketRuns,
  slotHoldingTicketRuns,
  openRunOfTicket,
  openTicketRunIssues,
  startTicketOnFloor,
  ticketRunIssue,
  type FloorTicketDeps,
} from "./floor-loop.js";
import type { StartedTicket } from "./implementation-loop-tick.js";

const TICKET: StartedTicket = {
  repo: "Acme/Widgets",
  taskId: "task-1",
  branch: "lore/implementation-loop/issue-7",
  issue: { number: 7, title: "Add the export button" },
  description: "Add the export button\n\nAs a user I want to export.",
  openPr: null,
  ownerId: 4242,
};

function scene(overrides: Partial<Omit<FloorTicketDeps, "floor">> = {}) {
  const recorded = recordedPlanFloor();
  const steps: string[] = [];
  const deps: FloorTicketDeps = {
    floor: {
      runsOf: async (repo) => new FloorRuns(repo, recorded.floor),
      blobs: recorded.floor.blobs,
    },
    claim: async (taskId) => {
      steps.push(`claim ${taskId}`);

      return true;
    },
    ensureBranch: (repo, branch) => {
      steps.push(`branch ${repo} ${branch}`);

      return Promise.resolve();
    },
    failTask: (taskId, reason) => {
      steps.push(`failed ${taskId}: ${reason}`);

      return Promise.resolve();
    },
    ...overrides,
  };
  const started = () =>
    recorded.requests.filter(({ path }) => path.endsWith("/start"));

  return { deps, steps, started };
}

describe("startTicketOnFloor", () => {
  it("claims task-1, makes the ticket's branch, then starts the implementation-loop line", async () => {
    const { deps, steps, started } = scene();

    await startTicketOnFloor(deps, TICKET);

    expect(steps).toEqual([
      "claim task-1",
      "branch Acme/Widgets lore/implementation-loop/issue-7",
    ]);
    expect(started().map((request) => request.path)).toEqual([
      "/assembly-lines/implementation-loop/start",
    ]);
  });

  it("starts the run on the branch keyed on backlog ticket-7, with the task, the ticket as a file, the issue's title and number, and event:4242 for the person who queued it as starter", async () => {
    const { deps, started } = scene();

    await startTicketOnFloor(deps, TICKET);

    expect(started()[0].body).toEqual({
      repo: "github.com/acme/widgets",
      startItems: {
        repo: {
          kind: "git",
          ref: "github.com/acme/widgets@lore/implementation-loop/issue-7",
          by: "lore",
        },
        backlog: { kind: "value", ref: "ticket-7", by: "lore" },
        task_id: { kind: "value", ref: "task-1", by: "lore" },
        ticket: { kind: "file", ref: PLAN_BLOB_HASH, by: "lore" },
        started_by: { kind: "value", ref: "event:4242", by: "lore" },
        issue_title: {
          kind: "value",
          ref: "Add the export button",
          by: "lore",
        },
        issue_number: { kind: "value", ref: "7", by: "lore" },
      },
    });
  });

  it("starts the run with pull request 9's url as pr_url when the branch is resumed with one open", async () => {
    const { deps, started } = scene();

    await startTicketOnFloor(deps, {
      ...TICKET,
      openPr: { number: 9, url: "https://github.com/acme/widgets/pull/9" },
    });

    expect(started()[0].body).toMatchObject({
      startItems: {
        pr_url: {
          kind: "value",
          ref: "https://github.com/acme/widgets/pull/9",
          by: "lore",
        },
      },
    });
  });

  it("starts the run as event: when nobody is known to have queued the ticket", async () => {
    const { deps, started } = scene();

    await startTicketOnFloor(deps, { ...TICKET, ownerId: null });

    expect(started()[0].body).toMatchObject({
      startItems: {
        started_by: { kind: "value", ref: "event:", by: "lore" },
      },
    });
  });

  it("starts nothing when another process claimed task-1 first", async () => {
    const { deps, steps, started } = scene({ claim: async () => false });

    await startTicketOnFloor(deps, TICKET);

    expect(steps).toEqual([]);
    expect(started()).toEqual([]);
  });

  it("fails task-1 with the reason and rethrows when the branch cannot be made", async () => {
    const { deps, steps } = scene({
      ensureBranch: () => Promise.reject(new Error("GitHub 502")),
    });

    await expect(startTicketOnFloor(deps, TICKET)).rejects.toThrow(
      new Error("GitHub 502"),
    );
    expect(steps).toEqual([
      "claim task-1",
      "failed task-1: the ticket could not be started on the floor: GitHub 502",
    ]);
  });
});

function loopRun(id: string, backlog: string) {
  return planRun({
    id,
    lineId: "implementation-loop",
    startItems: { backlog: { kind: "value", ref: backlog, by: "lore" } },
  });
}

describe("openFloorTicketRuns", () => {
  it("asks the floor for the open implementation-loop runs of github.com/acme/widgets, whatever their subject", async () => {
    const { floor, requests } = recordedPlanFloor();

    await openFloorTicketRuns(new FloorRuns("Acme/Widgets", floor));

    expect(requests.map((request) => request.path)).toEqual([
      "/assembly-runs?repo=github.com%2Facme%2Fwidgets&line=implementation-loop&open=true",
    ]);
  });

  it("answers the runs keyed backlog:ticket-7 and backlog:ticket-9", async () => {
    const { floor } = recordedPlanFloor({
      runs: [loopRun("run-7", "ticket-7"), loopRun("run-9", "ticket-9")],
    });

    const open = await openFloorTicketRuns(
      new FloorRuns("acme/widgets", floor),
    );

    expect(open.map(({ id }) => id)).toEqual(["run-7", "run-9"]);
  });

  it("counts a run keyed backlog:tickets, started before tickets had a key of their own, as an open ticket run", async () => {
    const { floor } = recordedPlanFloor({
      runs: [loopRun("run-old", "tickets")],
    });

    const open = await openFloorTicketRuns(
      new FloorRuns("acme/widgets", floor),
    );

    expect(open.map(({ id }) => id)).toEqual(["run-old"]);
  });

  it("leaves out an upkeep run keyed backlog:upkeep-12 and a plan task run keyed backlog:spec-task-t1", async () => {
    const { floor } = recordedPlanFloor({
      runs: [
        loopRun("run-upkeep", "upkeep-12"),
        loopRun("run-plan", "spec-task-t1"),
        loopRun("run-7", "ticket-7"),
      ],
    });

    const open = await openFloorTicketRuns(
      new FloorRuns("acme/widgets", floor),
    );

    expect(open.map(({ id }) => id)).toEqual(["run-7"]);
  });

  it("answers ticket runs 7 and 9 on page two, behind 50 upkeep runs filling page one", async () => {
    const upkeep = Array.from({ length: 50 }, (_, index) =>
      loopRun(`run-upkeep-${index}`, `upkeep-${index}`),
    );
    const { floor } = recordedPlanFloor({
      runs: [
        ...upkeep,
        loopRun("run-7", "ticket-7"),
        loopRun("run-9", "ticket-9"),
      ],
      runsPerPage: 50,
    });

    const open = await openFloorTicketRuns(
      new FloorRuns("acme/widgets", floor),
    );

    expect(open.map(({ id }) => id)).toEqual(["run-7", "run-9"]);
  });

  it("answers nothing when the repository has no loop run open", async () => {
    const { floor } = recordedPlanFloor();

    expect(
      await openFloorTicketRuns(new FloorRuns("acme/widgets", floor)),
    ).toEqual([]);
  });

  it("leaves a run waiting at await-pr for its merge out of max_parallel, so issue 12's run at tdd-round alone holds the one slot", async () => {
    const { floor } = recordedPlanFloor({
      runs: [loopRun("run-11", "ticket-11"), loopRun("run-12", "ticket-12")],
      visits: {
        "run-11": [
          planVisit("tdd-round", null, { finishedAt: "t" }),
          planVisit("await-pr", null),
        ],
        "run-12": [planVisit("tdd-round", null)],
      },
    });

    const open = await slotHoldingTicketRuns(
      {
        runs: new FloorRuns("acme/widgets", floor),
        visits: (runId) => floor.stationRuns.list({ run: runId }),
      },
      async () => true,
    );

    expect(open.map(({ id }) => id)).toEqual(["run-12"]);
  });

  it("keeps run-13 in max_parallel while it waits at await-pr on a head whose CI is not green, freeing only run-11's slot", async () => {
    const { floor } = recordedPlanFloor({
      runs: [
        loopRun("run-11", "ticket-11"),
        loopRun("run-12", "ticket-12"),
        loopRun("run-13", "ticket-13"),
      ],
      visits: {
        "run-11": [planVisit("await-pr", null)],
        "run-12": [planVisit("tdd-round", null)],
        "run-13": [planVisit("await-pr", null)],
      },
    });

    const open = await slotHoldingTicketRuns(
      {
        runs: new FloorRuns("acme/widgets", floor),
        visits: (runId) => floor.stationRuns.list({ run: runId }),
      },
      async (run) => run.id === "run-11",
    );

    expect(open.map(({ id }) => id)).toEqual(["run-12", "run-13"]);
  });

  it("hands the readiness read run-11's visits, so the pull request open-pr produced is found though a ticket run starts with no pr_url", async () => {
    const { floor } = recordedPlanFloor({
      runs: [loopRun("run-11", "ticket-11")],
      visits: {
        "run-11": [
          planVisit("open-pr", {
            outcome: "success",
            produced: { pr_url: "https://github.com/acme/widgets/pull/41" },
          }),
          planVisit("await-pr", null),
        ],
      },
    });
    const seen: unknown[] = [];

    const open = await slotHoldingTicketRuns(
      {
        runs: new FloorRuns("acme/widgets", floor),
        visits: (runId) => floor.stationRuns.list({ run: runId }),
      },
      async (_run, visits) => {
        seen.push(
          visits.flatMap(({ report }) => report?.produced?.pr_url ?? []),
        );

        return true;
      },
    );

    expect([seen, open]).toEqual([
      [["https://github.com/acme/widgets/pull/41"]],
      [],
    ]);
  });
});

describe("openRunOfTicket", () => {
  const forIssue = (id: string, backlog: string, issueNumber: number) => {
    const run = loopRun(id, backlog);

    return {
      ...run,
      startItems: {
        ...run.startItems,
        issue_number: {
          kind: "value" as const,
          ref: `${issueNumber}`,
          by: "lore",
        },
      },
    };
  };

  it("answers the id of run-9, whose issue_number is 9, among the open runs of tickets 7 and 9", async () => {
    const { floor } = recordedPlanFloor({
      runs: [
        forIssue("run-7", "ticket-7", 7),
        forIssue("run-9", "ticket-9", 9),
      ],
    });

    expect(
      await openRunOfTicket(new FloorRuns("acme/widgets", floor), 9),
    ).toEqual({
      id: "run-9",
    });
  });

  it("answers null when no open ticket run is for issue 11", async () => {
    const { floor } = recordedPlanFloor({
      runs: [forIssue("run-9", "ticket-9", 9)],
    });

    expect(
      await openRunOfTicket(new FloorRuns("acme/widgets", floor), 11),
    ).toBeNull();
  });
});

describe("ticketRunIssue", () => {
  it("answers 9 for a run whose issue_number is 9 and null for a run keyed backlog:tickets that names no issue", () => {
    const named = loopRun("run-9", "ticket-9");
    const withIssue = {
      ...named,
      startItems: {
        ...named.startItems,
        issue_number: { kind: "value" as const, ref: "9", by: "lore" },
      },
    };

    expect([
      ticketRunIssue(withIssue),
      ticketRunIssue(loopRun("run-old", "tickets")),
    ]).toEqual([9, null]);
  });
});

describe("openTicketRunIssues", () => {
  it("reads issue 7 from the legacy run on lore/implementation-loop/issue-7 beside the floor run of backlog:tickets", () => {
    expect(
      openTicketRunIssues({ branch: "lore/implementation-loop/issue-7" }, [
        loopRun("run-old", "tickets"),
      ]),
    ).toEqual([7, null]);
  });

  it("answers null for a legacy run on main or on no branch, and nothing without one", () => {
    expect([
      openTicketRunIssues({ branch: "main" }, []),
      openTicketRunIssues({ branch: null }, []),
      openTicketRunIssues(null, []),
    ]).toEqual([[null], [null], []]);
  });
});
