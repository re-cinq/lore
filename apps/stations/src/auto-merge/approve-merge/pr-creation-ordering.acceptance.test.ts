import { describe, it, expect } from "vitest";
import { InMemoryTaskQueue } from "@re-cinq/lore-shared/project/tasks/task-queue-memory.js";
import { InMemoryTaskStore } from "@re-cinq/lore-shared/project/tasks/task-store-memory.js";
import { createDependencyPort } from "../../outbound/task-ordering.js";
import {
  approveAndMerge,
  type Approver,
  type MergeProject,
} from "./approve-merge.js";

const LORE = "lore-agent[bot]";
const TASK_7 = "00000000-0000-0000-0000-000000000007";
const TASK_8 = "00000000-0000-0000-0000-000000000008";

describe("PR-creation-time merge ordering in auto-merge", () => {
  it("refuses to arm or merge a later-created sibling PR while an earlier-created independent sibling PR in the same task group is open, and merges the earlier-created PR", async () => {
    const project = buildMergeProject([
      {
        number: 7,
        state: "open",
        createdAt: "2026-10-15T10:30:00Z",
        author: LORE,
        nodeId: "node7",
        baseBranch: "main",
        autoMerge: false,
        body: `Older task, newer PR.

Lore-Task: ${TASK_7}`,
      },
      {
        number: 8,
        state: "open",
        createdAt: "2026-10-15T10:15:00Z",
        author: LORE,
        nodeId: "node8",
        baseBranch: "main",
        autoMerge: false,
        body: `Newer task, older PR.

Lore-Task: ${TASK_8}`,
      },
    ]);
    const approver: Approver = {
      login: LORE,
      approve: async () => {},
    };

    const step7 = await approveAndMerge(project, approver, 7);
    const step8 = await approveAndMerge(project, approver, 8);

    expect({ step7, step8 }).toEqual({
      step7: {
        outcome: "failed",
        reason: expect.stringContaining("dependency"),
      },
      step8: { outcome: "success", state: "merged" },
    });
  });
});

interface StubPull {
  number: number;
  state: "open" | "closed";
  createdAt: string;
  author: string;
  nodeId: string;
  baseBranch: string;
  autoMerge: boolean;
  body: string;
}

function buildMergeProject(pulls: StubPull[]): MergeProject {
  const store = new InMemoryTaskStore([
    {
      id: TASK_7,
      task_group_id: "group-1",
      created_at: "2026-10-15T09:00:00Z",
      context_bundle: { spec_task_id: "T001", depends_on: [] },
    },
    {
      id: TASK_8,
      task_group_id: "group-1",
      created_at: "2026-10-15T10:00:00Z",
      context_bundle: { spec_task_id: "T002", depends_on: [] },
    },
  ]);
  const queue = new InMemoryTaskQueue([
    { id: TASK_7, pr_number: 7 },
    { id: TASK_8, pr_number: 8 },
  ]);
  const ordering = createDependencyPort(store, queue);

  return {
    pulls: {
      get: async (n) =>
        pulls.find((candidate) => candidate.number === n) ?? null,
      getBranchRule: async () => ({
        requiredApprovals: 0,
        codeOwnersReview: false,
      }),
      enableAutoMerge: async () => {},
      merge: async () => {},
    },
    codeOwners: async () => [],
    askCodeOwners: async () => {},
    loopOn: async () => true,
    audit: { write: async () => {} },
    ...ordering,
  };
}
