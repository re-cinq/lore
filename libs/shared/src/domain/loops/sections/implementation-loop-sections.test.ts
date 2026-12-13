import { describe, expect, it } from "vitest";
import type { IssueRef } from "../../issue-ref.js";
import type {
  LoopRunRow,
  LoopTaskRow,
  NodeRow,
} from "./implementation-loop-ticket.js";
import {
  readImplementationLoop,
  type ImplementationLoopReads,
  type LoopTasksQuery,
} from "./implementation-loop-sections.js";

const issue = (
  number: number,
  labels: string[],
  extra: Partial<IssueRef> = {},
): IssueRef => ({
  repo: "re-cinq/lore",
  number,
  title: `Ticket ${number}`,
  state: "open",
  labels,
  url: `https://gh/i/${number}`,
  createdAt: `2026-11-${String(number).padStart(2, "0")}T00:00:00Z`,
  ...extra,
});

const task = (issueNumber: number, status: string): LoopTaskRow => ({
  id: `task-${issueNumber}`,
  created_at: new Date("2026-11-20T10:00:00.000Z"),
  status,
  description: `Ticket ${issueNumber}`,
  issue_number: issueNumber,
  issue_url: `https://gh/i/${issueNumber}`,
  pr_url: null,
  failure_reason: null,
});

interface Scene {
  issues?: IssueRef[];
  tasks?: LoopTaskRow[];
  branches?: string[];
  runs?: LoopRunRow[];
  nodeRows?: NodeRow[];
  get?: (number: number) => Promise<IssueRef | null>;
}

function sceneReads(scene: Scene) {
  const asked = {
    loopTasks: [] as LoopTasksQuery[],
    blockers: [] as number[],
    pullReads: 0,
    runIndex: [] as string[][],
  };
  const reads: ImplementationLoopReads = {
    openIssues: async () => scene.issues ?? [],
    loopTasks: async (query) => {
      asked.loopTasks.push(query);

      return scene.tasks ?? [];
    },
    issues: {
      openBlockers: async (number) => {
        asked.blockers.push(number);

        return [12];
      },
      get: scene.get ?? (async () => null),
    },
    openPullBranches: async () => {
      asked.pullReads++;

      return scene.branches ?? [];
    },
    currentRunIds: async () => ["run-3"],
    runIndex: async (taskRows) => {
      asked.runIndex.push(taskRows.map((row) => row.id));

      return {
        runByTask: new Map((scene.runs ?? []).map((run) => [run.task_id, run])),
        nodeRows: scene.nodeRows ?? [],
      };
    },
  };

  return { asked, reads };
}

const numbers = (rows: readonly { issue_number: number }[]) =>
  rows.map((row) => row.issue_number);

describe("readImplementationLoop", () => {
  it("answers running #3 as current, #5 before low-priority #6 in the backlog, lore:blocked #2 as parked, #4 with its open pull request as awaiting merge, completed #7 as recent, and open run run-3", async () => {
    const { asked, reads } = sceneReads({
      issues: [
        issue(2, ["priority:high", "lore:blocked"]),
        issue(3, ["priority:high"]),
        issue(4, ["priority:high"]),
        issue(5, ["priority:high"]),
        issue(6, ["priority:low"]),
      ],
      tasks: [task(3, "running"), task(4, "completed"), task(7, "completed")],
      branches: ["lore/implementation-loop/issue-4"],
    });

    const loop = await readImplementationLoop(reads, {});

    expect({
      current: numbers(loop.current),
      backlog: numbers(loop.backlog),
      parked: numbers(loop.parked),
      awaiting_merge: numbers(loop.awaiting_merge),
      recent: numbers(loop.recent),
      current_run_ids: loop.current_run_ids,
      pullReads: asked.pullReads,
      runIndex: asked.runIndex,
    }).toEqual({
      current: [3],
      backlog: [5, 6],
      parked: [2],
      awaiting_merge: [4],
      recent: [7],
      current_run_ids: ["run-3"],
      pullReads: 1,
      runIndex: [["task-3", "task-4", "task-7"]],
    });
  });

  it("asks for the tasks of open issues #5 and #6 for 10 recent tickets by default and 16 for a page showing 15", async () => {
    const { asked, reads } = sceneReads({
      issues: [issue(5, ["priority:high"]), issue(6, ["priority:low"])],
    });

    await readImplementationLoop(reads, {});
    await readImplementationLoop(reads, { recent: 15 });

    expect(asked.loopTasks).toEqual([
      { openIssueNumbers: [5, 6], recentLimit: 10 },
      { openIssueNumbers: [5, 6], recentLimit: 16 },
    ]);
  });

  it("reads no pull requests when the only settled task is on issue #7, which is not queued", async () => {
    const { asked, reads } = sceneReads({
      issues: [issue(5, ["priority:high"])],
      tasks: [task(7, "merged")],
    });

    const loop = await readImplementationLoop(reads, {});

    expect({
      pullReads: asked.pullReads,
      recent: numbers(loop.recent),
    }).toEqual({ pullReads: 0, recent: [7] });
  });

  it("cuts Recently addressed to 10 of 12 completed tickets when the page names no count", async () => {
    const { reads } = sceneReads({
      tasks: Array.from({ length: 12 }, (_, at) => task(20 + at, "completed")),
    });

    const loop = await readImplementationLoop(reads, {});

    expect(numbers(loop.recent)).toEqual([
      20, 21, 22, 23, 24, 25, 26, 27, 28, 29,
    ]);
  });

  it("holds #9 on blocked-by #12 and on #7 its text depends on when #7 cannot be read, leaves #10 whose dependency #11 is closed unheld, and asks for blocked-by links of #9 alone", async () => {
    const { asked, reads } = sceneReads({
      issues: [
        issue(9, ["priority:high"], {
          blockedByCount: 1,
          body: "Depends on #7",
        }),
        issue(10, ["priority:high"], { body: "Depends on #11" }),
      ],
      get: async (number) =>
        number === 11
          ? issue(11, [], { state: "closed" })
          : Promise.reject(new Error("GitHub answered 502")),
    });

    const loop = await readImplementationLoop(reads, {});

    expect({
      blockers: asked.blockers,
      holds: loop.backlog.map((row) => [row.issue_number, row.hold?.kind]),
      message: loop.backlog[0]?.hold?.message,
    }).toEqual({
      blockers: [9],
      holds: [
        [9, "waits_on_blockers"],
        [10, undefined],
      ],
      message: "Waits on #12, #7, which are still open.",
    });
  });

  it("shows #3's failed task revived by a running run as current, not recent", async () => {
    const { reads } = sceneReads({
      issues: [issue(3, ["priority:high"])],
      tasks: [task(3, "failed")],
      runs: [
        {
          id: "run-3",
          task_id: "task-3",
          status: "running",
          reason: null,
          graph: null,
        },
      ],
    });

    const loop = await readImplementationLoop(reads, {});

    expect({
      current: loop.current.map((row) => [row.issue_number, row.run_id]),
      backlog: numbers(loop.backlog),
      recent: numbers(loop.recent),
    }).toEqual({ current: [[3, "run-3"]], backlog: [], recent: [] });
  });

  it("puts ticket 12, whose run waits at await-pr for the merge, under Awaiting merge instead of Current, reading no pull requests", async () => {
    const { asked, reads } = sceneReads({
      issues: [issue(12, ["priority:high"])],
      tasks: [{ ...task(12, "running"), pr_url: "https://gh/p/12" }],
      runs: [
        {
          id: "run-12",
          task_id: "task-12",
          status: "running",
          reason: null,
          graph: {
            nodes: [
              { id: "tdd-round", type: "agent" },
              { id: "await-pr", type: "pr_review" },
            ],
          },
        },
      ],
      nodeRows: [
        {
          assembly_run_id: "run-12",
          node_id: "tdd-round",
          iteration: 1,
          outcome: "success",
        },
        {
          assembly_run_id: "run-12",
          node_id: "await-pr",
          iteration: 1,
          outcome: null,
        },
      ],
    });

    const loop = await readImplementationLoop(reads, {});

    expect({
      current: numbers(loop.current),
      awaitingMerge: numbers(loop.awaiting_merge),
      pullReads: asked.pullReads,
    }).toEqual({ current: [], awaitingMerge: [12], pullReads: 0 });
  });

  it("leaves a completed task with no issue out of recent, holds queued #5 on its failed attempt's 403, and dates #6, which has no url or creation time, nowhere", async () => {
    const { reads } = sceneReads({
      issues: [
        issue(5, ["priority:high"]),
        issue(6, ["priority:low"], { url: undefined, createdAt: undefined }),
      ],
      tasks: [
        { ...task(0, "completed"), id: "task-none", issue_number: null },
        {
          ...task(5, "failed"),
          failure_reason: "GitHub answered 403 Resource not accessible",
        },
      ],
    });

    const loop = await readImplementationLoop(reads, {});

    expect({
      recent: numbers(loop.recent),
      backlog: loop.backlog.map((row) => [
        row.issue_number,
        row.hold?.kind ?? null,
        row.issue_url,
        row.created_at,
      ]),
    }).toEqual({
      recent: [5],
      backlog: [
        [5, "failed", "https://gh/i/5", "2026-11-05T00:00:00.000Z"],
        [6, null, null, null],
      ],
    });
  });

  it("rejects with GitHub's error when the open issues cannot be read, asking for no tasks", async () => {
    const { asked, reads } = sceneReads({});

    await expect(
      readImplementationLoop(
        {
          ...reads,
          openIssues: () => Promise.reject(new Error("GitHub answered 403")),
        },
        {},
      ),
    ).rejects.toThrow(new Error("GitHub answered 403"));
    expect(asked.loopTasks).toEqual([]);
  });

  it("rejects with the store's error when the loop's tasks throw before reading, leaving #9's blocker read that failed meanwhile handled", async () => {
    const { reads } = sceneReads({
      issues: [issue(9, ["priority:high"], { blockedByCount: 1 })],
    });

    await expect(
      readImplementationLoop(
        {
          ...reads,
          loopTasks: () => {
            throw new Error("pool closed");
          },
          issues: {
            ...reads.issues,
            openBlockers: () =>
              Promise.reject(new Error("GitHub answered 502")),
          },
        },
        {},
      ),
    ).rejects.toThrow(new Error("pool closed"));
  });

  it("rejects with the floor's error when the open ticket runs cannot be read", async () => {
    const { reads } = sceneReads({});

    await expect(
      readImplementationLoop(
        {
          ...reads,
          currentRunIds: () => Promise.reject(new Error("floor unreachable")),
        },
        {},
      ),
    ).rejects.toThrow(new Error("floor unreachable"));
  });
});
