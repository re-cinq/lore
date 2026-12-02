import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunFilter, RunPage, RunView } from "@re-cinq/floor-client";
import { FloorRuns } from "../../outbound/project/runs/runs.js";
import { InMemoryFloorRuns } from "../../outbound/project/runs/runs-memory.js";
import type { RunsPort } from "../../outbound/project/runs/runs-port.js";
import { LORE_BLOCKED_LABEL } from "./labels.js";
import {
  reapStuckLoopTasks,
  DEFAULT_REAP_RETRIES,
  reapRetriesFromEnv,
  type LoopReapDeps,
  type StuckTask,
} from "./loop-reap.js";

const task = (overrides: Partial<StuckTask> = {}): StuckTask => ({
  id: "task-1",
  target_repo: "re-cinq/lore",
  issue_number: 2016,
  created_at: "2026-10-07T17:58:00.000Z",
  updated_at: "2026-10-07T17:58:00.000Z",
  ...overrides,
});

function run(overrides: Partial<RunView> = {}): RunView {
  return {
    id: "run-1",
    lineId: "implementation-loop",
    lineHash: "hash-1",
    repo: "github.com/re-cinq/lore",
    subjectKey: "backlog:tickets",
    startItems: { task_id: { kind: "value", ref: "task-1", by: "lore" } },
    createdAt: "2026-10-07T17:58:00.000Z",
    outcome: null,
    reason: null,
    finishedAt: null,
    ...overrides,
  };
}

const EMPTY_PAGE: RunPage = { items: [], nextCursor: null };

const runOf = (taskId: string) =>
  run({
    id: `run-${taskId}`,
    startItems: { task_id: { kind: "value", ref: taskId, by: "lore" } },
  });

function runsOver(list: RunsPort["runs"]["list"]): LoopReapDeps["runsOf"] {
  const memory = new InMemoryFloorRuns();

  return async (repo) =>
    new FloorRuns(repo, {
      lines: memory.lines,
      runs: { ...memory.runs, list },
    });
}

function loreFailingOnPageTwo(
  filter: RunFilter,
  page?: { cursor?: string },
): Promise<RunPage> {
  if (!("repo" in filter) || filter.repo !== "github.com/re-cinq/lore") {
    return Promise.resolve(EMPTY_PAGE);
  }

  return page?.cursor
    ? Promise.reject(new Error("floor timed out"))
    : Promise.resolve({ items: [runOf("task-other")], nextCursor: "page-2" });
}

afterEach(() => {
  vi.restoreAllMocks();
});

function deps(
  overrides: Partial<Omit<LoopReapDeps, "tasks">> = {},
  taskOverrides: Partial<LoopReapDeps["tasks"]> = {},
) {
  const flipped: Array<{ id: string; status: string; extra?: unknown }> = [];
  const events: Array<{ id: string; from: string; to: string }> = [];
  const comments: Array<{ repo: string; issueNumber: number; body: string }> =
    [];
  const labels: Array<{ repo: string; issueNumber: number; label: string }> =
    [];
  const base: LoopReapDeps = {
    runsOf: runsOver(async () => EMPTY_PAGE),
    tasks: {
      findStuckRunning: async () => [task()],
      countRecentFailures: async () => 0,
      setStatusIf: async (id, _expected, status, extra) => {
        flipped.push({ id, status, extra });

        return true;
      },
      recordEvent: async (id, from, to) => {
        events.push({ id, from: from ?? "", to: to ?? "" });
      },
      ...taskOverrides,
    },
    comment: async (repo, issueNumber, body) => {
      comments.push({ repo, issueNumber, body });
    },
    addLabel: async (repo, issueNumber, label) => {
      labels.push({ repo, issueNumber, label });
    },
    maxRetries: DEFAULT_REAP_RETRIES,
    ...overrides,
  };

  return { deps: base, flipped, events, comments, labels };
}

describe("reapStuckLoopTasks", () => {
  it("fails a stuck task with no matching floor run, records the event, and comments without a label below the bound", async () => {
    const { deps: d, flipped, events, comments, labels } = deps();

    const result = await reapStuckLoopTasks(d);

    expect({ flipped, events, comments, labels, result }).toEqual({
      flipped: [
        {
          id: "task-1",
          status: "failed",
          extra: { failure_reason: expect.stringContaining("no floor run") },
        },
      ],
      events: [{ id: "task-1", from: "running", to: "failed" }],
      comments: [
        {
          repo: "re-cinq/lore",
          issueNumber: 2016,
          body: expect.stringContaining("attempt 1 of 3"),
        },
      ],
      labels: [],
      result: expect.stringContaining("reaped 1 of 1"),
    });
  });

  it("leaves a task alone when the floor has ANY run carrying its task_id, open or finished", async () => {
    const { deps: d, flipped } = deps({
      runsOf: runsOver(async () => ({ items: [run()], nextCursor: null })),
    });

    await reapStuckLoopTasks(d);

    expect(flipped).toEqual([]);
  });

  it("leaves a task alone when its run is keyed backlog:ticket-7, whatever the subject the floor was asked for", async () => {
    const keyed = run({ subjectKey: "backlog:ticket-7" });
    const { deps: d, flipped } = deps({
      runsOf: runsOver(async (filter) => ({
        items: [keyed].filter(
          ({ subjectKey }) =>
            !("subject" in filter) || filter.subject === subjectKey,
        ),
        nextCursor: null,
      })),
    });

    await reapStuckLoopTasks(d);

    expect(flipped).toEqual([]);
  });

  it("leaves a task alone when its run is on page two of the floor's list, behind a run of task-2", async () => {
    const otherTaskRun = run({
      id: "run-2",
      startItems: { task_id: { kind: "value", ref: "task-2", by: "lore" } },
    });
    const { deps: d, flipped } = deps({
      runsOf: runsOver(async (_filter, page) =>
        page?.cursor === "page-2"
          ? { items: [run()], nextCursor: null }
          : { items: [otherTaskRun], nextCursor: "page-2" },
      ),
    });

    await reapStuckLoopTasks(d);

    expect(flipped).toEqual([]);
  });

  it("walks re-cinq/lore's loop runs once for its 3 stuck tasks and stops at page two, where the last of their runs is", async () => {
    const cursorsAsked: Array<string | undefined> = [];
    const pages: Record<string, RunPage> = {
      first: {
        items: [runOf("task-1"), runOf("task-2")],
        nextCursor: "page-2",
      },
      "page-2": { items: [runOf("task-3")], nextCursor: "page-3" },
    };
    const { deps: d, flipped } = deps(
      {
        runsOf: runsOver(async (_filter, page) => {
          cursorsAsked.push(page?.cursor);

          return pages[page?.cursor ?? "first"] ?? EMPTY_PAGE;
        }),
      },
      {
        findStuckRunning: async () =>
          ["task-1", "task-2", "task-3"].map((id) => task({ id })),
      },
    );

    await reapStuckLoopTasks(d);

    expect({ cursorsAsked, flipped }).toEqual({
      cursorsAsked: [undefined, "page-2"],
      flipped: [],
    });
  });

  it("leaves a task alone when the walk stops at the 100-page cap without finding its run", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let pagesRead = 0;
    const { deps: d, flipped } = deps({
      runsOf: runsOver(async () => ({
        items: [runOf(`other-${++pagesRead}`)],
        nextCursor: `page-${pagesRead + 1}`,
      })),
    });

    await reapStuckLoopTasks(d);

    expect({ pagesRead, flipped }).toEqual({ pagesRead: 100, flipped: [] });
  });

  it("leaves a task alone when the floor hands back cursor page-2 a second time before its run turned up", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { deps: d, flipped } = deps({
      runsOf: runsOver(async () => ({
        items: [runOf("task-2")],
        nextCursor: "page-2",
      })),
    });

    await reapStuckLoopTasks(d);

    expect(flipped).toEqual([]);
  });

  it("reaps acme/widgets' orphaned task-b though reading re-cinq/lore's loop runs fails on page two", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps: d, flipped } = deps(
      {
        runsOf: runsOver(loreFailingOnPageTwo),
      },
      {
        findStuckRunning: async () => [
          task({ id: "task-a" }),
          task({ id: "task-b", target_repo: "acme/widgets", issue_number: 7 }),
        ],
      },
    );

    await reapStuckLoopTasks(d);

    expect(flipped.map(({ id }) => id)).toEqual(["task-b"]);
  });

  it("reaps the task when the only floor run found belongs to a different task_id", async () => {
    const otherTaskRun = run({
      startItems: { task_id: { kind: "value", ref: "task-2", by: "lore" } },
    });
    const { deps: d, flipped } = deps({
      runsOf: runsOver(async () => ({
        items: [otherTaskRun],
        nextCursor: null,
      })),
    });

    await reapStuckLoopTasks(d);

    expect(flipped).toHaveLength(1);
  });

  it("labels lore:blocked and words the comment as a stop, once the per-issue count reaches the bound", async () => {
    const {
      deps: d,
      labels,
      comments,
    } = deps({}, { countRecentFailures: async () => DEFAULT_REAP_RETRIES - 1 });

    await reapStuckLoopTasks(d);

    expect(labels).toEqual([
      {
        repo: "re-cinq/lore",
        issueNumber: 2016,
        label: LORE_BLOCKED_LABEL,
      },
    ]);
    expect(comments[0].body).toContain(
      `${DEFAULT_REAP_RETRIES} of ${DEFAULT_REAP_RETRIES}`,
    );
  });

  it("does nothing further when another caller already won the status flip", async () => {
    const {
      deps: d,
      events,
      comments,
    } = deps({}, { setStatusIf: async () => false });

    await reapStuckLoopTasks(d);

    expect(events).toEqual([]);
    expect(comments).toEqual([]);
  });

  it("flips the task even with no issue number, but skips the comment/label/count step", async () => {
    const {
      deps: d,
      flipped,
      comments,
    } = deps(
      {},
      {
        findStuckRunning: async () => [task({ issue_number: null })],
        countRecentFailures: async () => {
          throw new Error("must not be called with no issue");
        },
      },
    );

    await reapStuckLoopTasks(d);

    expect(flipped).toHaveLength(1);
    expect(comments).toEqual([]);
  });
});

describe("reapRetriesFromEnv", () => {
  it("defaults to 3 when the env var is unset or not a positive integer", () => {
    expect(reapRetriesFromEnv({})).toBe(DEFAULT_REAP_RETRIES);
    expect(reapRetriesFromEnv({ LORE_LOOP_REAP_RETRIES: "0" })).toBe(
      DEFAULT_REAP_RETRIES,
    );
    expect(reapRetriesFromEnv({ LORE_LOOP_REAP_RETRIES: "nope" })).toBe(
      DEFAULT_REAP_RETRIES,
    );
  });

  it("reads a positive integer override", () => {
    expect(reapRetriesFromEnv({ LORE_LOOP_REAP_RETRIES: "5" })).toBe(5);
  });
});
