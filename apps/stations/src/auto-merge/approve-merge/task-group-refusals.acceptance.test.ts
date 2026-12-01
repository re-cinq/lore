import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { describe, it, expect } from "vitest";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { InMemoryTaskQueue } from "@re-cinq/lore-shared/project/tasks/task-queue-memory.js";
import { InMemoryTaskStore } from "@re-cinq/lore-shared/project/tasks/task-store-memory.js";
import type { SeedStoreTask } from "@re-cinq/lore-shared/project/tasks/task-store-memory.js";
import { createDependencyPort } from "../../outbound/task-ordering.js";
import {
  approveAndMerge,
  BLOCKED_BY_DEPENDENCY,
  type Approver,
  type MergeProject,
} from "./approve-merge.js";

const REPO = "re-cinq/lore";
const LORE = "lore-app[bot]";
const TASK_7 = "00000000-0000-0000-0000-000000000007";
const TASK_8 = "00000000-0000-0000-0000-000000000008";

describe("Task-group sibling resolution refuses when it cannot prove the dependency merged", () => {
  it("does not merge or arm a dependent PR when the task-group lookup fails", async () => {
    const tasks: SeedStoreTask[] = [
      groupTask(TASK_8, "2026-10-15T09:00:00Z", "T001", []),
      groupTask(TASK_7, "2026-10-15T10:00:00Z", "T002", ["T001"]),
    ];
    const store = new InMemoryTaskStore(tasks);

    store.listByGroup = async () => {
      throw new Error("connection terminated unexpectedly");
    };
    const pulls = [
      pullRef(7, { body: `Dependent PR.\n\nLore-Task: ${TASK_7}` }),
      pullRef(8, { body: `Dependency PR.\n\nLore-Task: ${TASK_8}` }),
    ];
    const writes: string[] = [];
    const project = mergeProjectOver(pulls, store, writes);
    const approver: Approver = { login: LORE, approve: async () => {} };

    const step = await approveAndMerge(project, approver, 7).catch(
      (error: unknown) => ({ outcome: "threw", error: String(error) }),
    );

    expect({ outcome: step.outcome, writes }).toEqual({
      outcome: expect.not.stringMatching(/^success$/),
      writes: [],
    });
  });

  it("does not merge a dependent PR when a sibling's PR read fails while ordering by PR creation time", async () => {
    const tasks: SeedStoreTask[] = [
      groupTask(TASK_8, "2026-10-15T09:00:00Z", "T001", []),
      groupTask(TASK_7, "2026-10-15T10:00:00Z", "T002", []),
    ];
    const store = new InMemoryTaskStore(tasks);
    const pulls = [
      pullRef(7, {
        createdAt: "2026-10-15T10:30:00Z",
        body: `Newer PR.\n\nLore-Task: ${TASK_7}`,
      }),
    ];
    const writes: string[] = [];
    const project = mergeProjectOver(pulls, store, writes);

    project.pulls.get = async (number) => {
      enforceTrue(number !== 8, Error, "GitHub 502");

      return pulls.find((p) => p.number === number) ?? null;
    };
    const approver: Approver = { login: LORE, approve: async () => {} };

    const step = await approveAndMerge(project, approver, 7).catch(
      (error: unknown) => ({ outcome: "threw", error: String(error) }),
    );

    expect({ outcome: step.outcome, writes }).toEqual({
      outcome: expect.not.stringMatching(/^success$/),
      writes: [],
    });
  });

  it("does not resolve a task-group dependency in another repository against this repository's PR of the same number", async () => {
    const tasks: SeedStoreTask[] = [
      {
        ...groupTask(TASK_8, "2026-10-15T09:00:00Z", "T001", []),
        target_repo: "re-cinq/other",
      },
      groupTask(TASK_7, "2026-10-15T10:00:00Z", "T002", ["T001"]),
    ];
    const store = new InMemoryTaskStore(tasks);
    const pulls = [
      pullRef(7, { body: `Dependent PR.\n\nLore-Task: ${TASK_7}` }),
      pullRef(8, {
        state: "closed",
        mergedAt: "2026-10-14T12:00:00Z",
        body: "An unrelated PR in this repository that happens to be #8.",
      }),
    ];
    const writes: string[] = [];
    const project = mergeProjectOver(pulls, store, writes);
    const approver: Approver = { login: LORE, approve: async () => {} };

    const step = await approveAndMerge(project, approver, 7);

    expect({ step, writes }).toEqual({
      step: { outcome: "failed", reason: BLOCKED_BY_DEPENDENCY },
      writes: [],
    });
  });

  it("refuses to arm or merge a dependent PR in auto-merge when its task-group dependency sits outside the newest 200 tasks", async () => {
    const tasks: SeedStoreTask[] = [
      ...newerFillerTasks(205),
      groupTask(TASK_8, "2026-10-15T09:00:00Z", "T001", []),
      groupTask(TASK_7, "2026-10-15T10:00:00Z", "T002", ["T001"]),
    ];
    const store = new InMemoryTaskStore(tasks);
    const pulls = [
      pullRef(7, {
        createdAt: "2026-10-15T10:30:00Z",
        body: `Dependent PR.\n\nLore-Task: ${TASK_7}`,
      }),
      pullRef(8, {
        createdAt: "2026-10-15T10:15:00Z",
        body: `Dependency PR.\n\nLore-Task: ${TASK_8}`,
      }),
    ];
    const writes: string[] = [];
    const project = mergeProjectOver(pulls, store, writes);
    const approver: Approver = { login: LORE, approve: async () => {} };

    const step = await approveAndMerge(project, approver, 7);

    expect({ step, writes }).toEqual({
      step: { outcome: "failed", reason: BLOCKED_BY_DEPENDENCY },
      writes: [],
    });
  });
});

function newerFillerTasks(count: number): SeedStoreTask[] {
  return Array.from({ length: count }, (_, index) => {
    const hour = String(Math.floor(index / 60)).padStart(2, "0");
    const minute = String(index % 60).padStart(2, "0");

    return {
      id: `00000000-0000-0000-0001-${String(index).padStart(12, "0")}`,
      target_repo: "other/repo",
      task_group_id: "other-group",
      created_at: `2026-10-16T${hour}:${minute}:00Z`,
      context_bundle: { spec_task_id: `F${index}`, depends_on: [] },
    };
  });
}

function groupTask(
  id: string,
  createdAt: string,
  specTaskId: string,
  dependsOn: string[],
): SeedStoreTask {
  return {
    id,
    target_repo: REPO,
    task_group_id: "group-1",
    created_at: createdAt,
    context_bundle: { spec_task_id: specTaskId, depends_on: dependsOn },
  };
}

function mergeProjectOver(
  pulls: PullRef[],
  store: InMemoryTaskStore,
  writes: string[],
): MergeProject {
  const queue = new InMemoryTaskQueue([
    { id: TASK_7, pr_number: 7 },
    { id: TASK_8, pr_number: 8 },
  ]);
  const ordering = createDependencyPort(store, queue);

  return {
    pulls: {
      get: async (number) => pulls.find((p) => p.number === number) ?? null,
      getBranchRule: async () => ({
        requiredApprovals: 0,
        codeOwnersReview: false,
      }),
      enableAutoMerge: async () => {
        writes.push("arm");
      },
      merge: async (number) => {
        writes.push(`merge #${number}`);
      },
    },
    codeOwners: async () => [],
    askCodeOwners: async () => {},
    loopOn: async () => true,
    audit: { write: async () => {} },
    ...ordering,
  };
}

function pullRef(number: number, fields: Partial<PullRef> = {}): PullRef {
  return {
    repo: REPO,
    number,
    title: `PR ${number}`,
    branch: `lore/${number}`,
    state: "open",
    labels: [],
    url: `https://github.com/${REPO}/pull/${number}`,
    author: LORE,
    headSha: `sha${number}`,
    baseBranch: "main",
    nodeId: `node${number}`,
    autoMerge: false,
    ...fields,
  };
}
