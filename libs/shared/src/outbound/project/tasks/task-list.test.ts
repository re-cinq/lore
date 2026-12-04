import { describe, it, expect } from "vitest";
import { TaskList } from "./task-list.js";
import type { PipelineTask } from "../../../domain/types.js";
import type { TaskStorePort, TaskAction } from "./task-store-port.js";

function row(id: string, status: string, repo = "re-cinq/lore"): PipelineTask {
  return {
    id,
    description: "d",
    task_type: "implementation",
    status,
    target_repo: repo,
    review_iteration: 0,
    created_by: "tester",
    created_at: "2026-06-08T00:00:00Z",
    updated_at: "2026-06-08T00:00:00Z",
    priority: "normal",
  };
}

function fakeStore(rows: PipelineTask[]): TaskStorePort {
  const byStatus = (repo: string, status: string) =>
    rows.filter((r) => r.target_repo === repo && r.status === status);

  return {
    pending: async (repo) => byStatus(repo, "pending"),
    running: async (repo) => byStatus(repo, "running"),
    executed: async (repo) => byStatus(repo, "merged"),
    findOpenLike: async ({ repo, taskType, descriptionPrefix, statuses }) =>
      rows.filter(
        (r) =>
          r.target_repo === repo &&
          r.task_type === taskType &&
          r.description.startsWith(descriptionPrefix) &&
          statuses.includes(r.status),
      ),
    listByGroup: async (groupId) =>
      rows.filter((r) => r.task_group_id === groupId),
    driftTasksForSpec: async () => [],
    findStuckRunning: async () => [],
    countRecentFailures: async () => 0,
    recentForRepo: async (repo, limit) =>
      rows.filter((r) => r.target_repo === repo).slice(0, limit),
    countCreatedSince: async (repo, since) =>
      rows.filter(
        (r) => r.target_repo === repo && new Date(r.created_at) >= since,
      ).length,
    create: async (input) => ({
      task_id: "new",
      task_type: input.taskType ?? "general",
      status: "pending",
      priority: "normal",
      created_at: "2026-01-01T00:00:00Z",
    }),
    retry: async (id) => ({ task_id: "new", status: "pending", retry_of: id }),
    list: async () => ({ tasks: rows, total: rows.length }),
    getById: async (id) => rows.find((r) => r.id === id) ?? null,
    getWithEvents: async (id) => {
      const r = rows.find((row) => row.id === id);

      return r ? { ...r, events: [] } : null;
    },
    setStatus: async (id, status) => {
      const r = rows.find((row) => row.id === id);

      if (r) {
        r.status = status;
      }
    },
    setStatusIf: async (id, expectedStatus, status) => {
      const r = rows.find((row) => row.id === id);

      if (!r || r.status !== expectedStatus) {
        return false;
      }
      r.status = status;

      return true;
    },
    updateStatus: async (id, status) => {
      const r = rows.find((row) => row.id === id);

      if (r) {
        r.status = status;
      }
    },
    recordEvent: async () => {},
    cancel: async (id) => ({ task_id: id, status: "cancelled" }),
    markMerged: async (id) => ({ task_id: id, status: "merged" }),
    transition: async (id, action: TaskAction) => {
      const r = rows.find((row) => row.id === id)!;

      const statusAfterAction: Record<TaskAction, string> = {
        cancel: "cancelled",
        retry: "retried",
      };

      r.status = statusAfterAction[action];

      return r;
    },
  };
}

describe("TaskList", () => {
  it("returns pending Tasks for the repo as typed wrappers", async () => {
    const facade = new TaskList(
      "re-cinq/lore",
      fakeStore([
        row("a", "pending"),
        row("b", "running"),
        row("c", "pending", "other/repo"),
      ]),
    );

    const pending = await facade.pendingTasks();

    expect(
      pending.map((t) => ({ id: t.id, status: t.status, type: t.type })),
    ).toEqual([{ id: "a", status: "pending", type: "implementation" }]);
  });

  it("reflects the new status after cancel()", async () => {
    const facade = new TaskList(
      "re-cinq/lore",
      fakeStore([row("a", "pending")]),
    );

    const task = await facade.getById("a");

    await task!.cancel();

    expect(task!.status).toBe("cancelled");
  });

  it("carries issue 42 of the task it read, and null for a task with no issue", async () => {
    const facade = new TaskList(
      "re-cinq/lore",
      fakeStore([
        {
          ...row("a", "running"),
          issue_number: 42,
          task_group_id: "g1",
          context_bundle: { depends_on: [7] },
        },
        row("b", "running"),
      ]),
    );

    const [withIssue, without] = await Promise.all([
      facade.getById("a"),
      facade.getById("b"),
    ]);

    expect([withIssue!.issueNumber, without!.issueNumber]).toEqual([42, null]);
    expect([withIssue!.taskGroupId, without!.taskGroupId]).toEqual([
      "g1",
      null,
    ]);
    expect([withIssue!.contextBundle, without!.contextBundle]).toEqual([
      { depends_on: [7] },
      null,
    ]);
  });

  it("answers re-cinq/lore's 1 newest task of any status, leaving other/repo's out", async () => {
    const facade = new TaskList(
      "re-cinq/lore",
      fakeStore([
        row("c", "pending", "other/repo"),
        row("a", "merged"),
        row("b", "failed"),
      ]),
    );

    const recent = await facade.recent(1);

    expect(recent.map((t) => t.id)).toEqual(["a"]);
  });

  it("counts 2 tasks re-cinq/lore created since 2026-06-01, leaving other/repo's out", async () => {
    const facade = new TaskList(
      "re-cinq/lore",
      fakeStore([
        row("a", "merged"),
        row("b", "failed"),
        row("c", "pending", "other/repo"),
      ]),
    );

    expect(
      await facade.countCreatedSince(new Date("2026-06-01T00:00:00Z")),
    ).toBe(2);
  });
});
