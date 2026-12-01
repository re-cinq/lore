import { describe, it, expect } from "vitest";
import { InMemoryAudit } from "@re-cinq/lore-shared/project/audit/audit-memory.js";
import { Audit } from "@re-cinq/lore-shared/project/audit/audit.js";
import { InMemoryPrBlockedReasons } from "@re-cinq/lore-shared/project/pr-blocked-reasons/pr-blocked-reasons-memory.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { InMemoryTaskQueue } from "@re-cinq/lore-shared/project/tasks/task-queue-memory.js";
import { InMemoryTaskStore } from "@re-cinq/lore-shared/project/tasks/task-store-memory.js";
import { createDependencyPort } from "../outbound/task-ordering.js";
import { InMemoryCommentThread } from "./comment-thread-memory.js";
import {
  runBlockedReason,
  type BlockedReasonDeps,
  type BlockedReasonProject,
  type ReasonEvent,
} from "./station.js";

const REPO = "re-cinq/lore";
const OTHER_REPO = "other-org/other-repo";
const LORE = "lore-app[bot]";
const MERGED_AT = "2026-10-15T09:00:00Z";
const TASK_DEP = "00000000-0000-0000-0000-000000000001";
const TASK_DEPENDENT = "00000000-0000-0000-0000-000000000002";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe("pr_merged dependsOn audit payload for SC-002", () => {
  it("writes resolved dependency task UUIDs in dependsOn on the pr_merged audit payload when a dependent Lore PR merges", async () => {
    const pulls = [
      pullRef(7, {
        state: "closed",
        mergedAt: MERGED_AT,
        body: `Implements T002.

Lore-Task: ${TASK_DEPENDENT}`,
      }),
      pullRef(8, {
        state: "open",
        body: `Implements T001.

Lore-Task: ${TASK_DEP}`,
      }),
    ];
    const tasks = [
      taskRow({
        id: TASK_DEP,
        groupId: "group-1",
        specTaskId: "T001",
        dependsOn: [],
        createdAt: "2026-10-15T08:00:00Z",
        prNumber: 8,
      }),
      taskRow({
        id: TASK_DEPENDENT,
        groupId: "group-1",
        specTaskId: "T002",
        dependsOn: ["T001"],
        createdAt: "2026-10-15T08:05:00Z",
        prNumber: 7,
      }),
    ];
    const world = buildWorld(pulls, tasks);

    await runBlockedReason(mergedEvent(7), world.deps);

    expect(world.audit.entries).toEqual([
      {
        event_type: "pr_merged",
        task_id: TASK_DEPENDENT,
        repo: REPO,
        payload: {
          prNumber: 7,
          mergedAt: MERGED_AT,
          taskId: TASK_DEPENDENT,
          dependsOn: [TASK_DEP],
          sensitivePaths: [],
          approvedBy: [],
        },
      },
    ]);
  });

  it("writes an empty dependsOn array on the pr_merged audit payload when a merged Lore PR has no Lore-Task", async () => {
    const pulls = [
      pullRef(7, {
        state: "closed",
        mergedAt: MERGED_AT,
        body: "Routine change with no task footer.",
      }),
    ];
    const world = buildWorld(pulls, []);

    await runBlockedReason(mergedEvent(7), world.deps);

    expect(world.audit.entries).toEqual([
      {
        event_type: "pr_merged",
        task_id: null,
        repo: REPO,
        payload: {
          prNumber: 7,
          mergedAt: MERGED_AT,
          taskId: null,
          dependsOn: [],
          sensitivePaths: [],
          approvedBy: [],
        },
      },
    ]);
  });

  it("writes an empty dependsOn array on the pr_merged audit payload when the merged PR's task has no dependencies", async () => {
    const pulls = [
      pullRef(8, {
        state: "closed",
        mergedAt: MERGED_AT,
        body: `Implements T001.

Lore-Task: ${TASK_DEP}`,
      }),
    ];
    const tasks = [
      taskRow({
        id: TASK_DEP,
        groupId: "group-1",
        specTaskId: "T001",
        dependsOn: [],
        createdAt: "2026-10-15T08:00:00Z",
        prNumber: 8,
      }),
    ];
    const world = buildWorld(pulls, tasks);

    await runBlockedReason(mergedEvent(8), world.deps);

    expect(world.audit.entries).toEqual([
      {
        event_type: "pr_merged",
        task_id: TASK_DEP,
        repo: REPO,
        payload: {
          prNumber: 8,
          mergedAt: MERGED_AT,
          taskId: TASK_DEP,
          dependsOn: [],
          sensitivePaths: [],
          approvedBy: [],
        },
      },
    ]);
  });

  it("writes no reference that is not a task UUID into dependsOn when a dependency names no sibling task", async () => {
    const pulls = [
      pullRef(7, {
        state: "closed",
        mergedAt: MERGED_AT,
        body: `Implements T002.

Lore-Task: ${TASK_DEPENDENT}`,
      }),
    ];
    const tasks = [
      taskRow({
        id: TASK_DEPENDENT,
        groupId: "group-1",
        specTaskId: "T002",
        dependsOn: ["T999"],
        createdAt: "2026-10-15T08:05:00Z",
        prNumber: 7,
      }),
    ];
    const world = buildWorld(pulls, tasks);

    await runBlockedReason(mergedEvent(7), world.deps);

    const payloads = world.audit.entries.map(
      (entry) => entry.payload as { prNumber: number; dependsOn: string[] },
    );
    const strayRefs = payloads
      .flatMap((payload) => payload.dependsOn)
      .filter((ref) => !UUID.test(ref));

    expect(payloads.map((payload) => payload.prNumber)).toEqual([7]);
    expect(strayRefs).toEqual([]);
  });

  it("writes no pr_merged row when resolving the merged task's dependencies fails", async () => {
    const pulls = [
      pullRef(7, {
        state: "closed",
        mergedAt: MERGED_AT,
        body: `Implements T002.

Lore-Task: ${TASK_DEPENDENT}`,
      }),
    ];
    const world = buildWorld(pulls, [], {
      getTaskDependsOn: async () => {
        throw new Error("tasks store unreachable");
      },
    });

    await expect(runBlockedReason(mergedEvent(7), world.deps)).rejects.toThrow(
      "tasks store unreachable",
    );
    expect(world.audit.entries).toEqual([]);
  });

  it("writes no pr_merged row when the dependency lookup answers something that is not a list of task ids", async () => {
    const pulls = [
      pullRef(7, {
        state: "closed",
        mergedAt: MERGED_AT,
        body: `Implements T002.

Lore-Task: ${TASK_DEPENDENT}`,
      }),
    ];
    const wrappedDependsOn = { dependsOn: [TASK_DEP] } as unknown as string[];
    const world = buildWorld(pulls, [], {
      getTaskDependsOn: async () => wrappedDependsOn,
    });

    await expect(runBlockedReason(mergedEvent(7), world.deps)).rejects.toThrow(
      new TypeError("refs.filter is not a function"),
    );
    expect(world.audit.entries).toEqual([]);
  });

  it("writes an empty dependsOn array on the pr_merged audit payload when the project has no dependency lookup", async () => {
    const pulls = [
      pullRef(7, {
        state: "closed",
        mergedAt: MERGED_AT,
        body: `Implements T002.

Lore-Task: ${TASK_DEPENDENT}`,
      }),
    ];
    const world = buildWorld(pulls, [], { getTaskDependsOn: undefined });

    await runBlockedReason(mergedEvent(7), world.deps);

    expect(world.audit.entries).toEqual([
      {
        event_type: "pr_merged",
        task_id: TASK_DEPENDENT,
        repo: REPO,
        payload: {
          prNumber: 7,
          mergedAt: MERGED_AT,
          taskId: TASK_DEPENDENT,
          dependsOn: [],
          sensitivePaths: [],
          approvedBy: [],
        },
      },
    ]);
  });

  it("writes no dependency of another repository's task into dependsOn when a merged PR's Lore-Task names that task", async () => {
    const pulls = [
      pullRef(7, {
        state: "closed",
        mergedAt: MERGED_AT,
        body: `Implements T002.

Lore-Task: ${TASK_DEPENDENT}`,
      }),
    ];
    const tasks = [
      taskRow({
        id: TASK_DEP,
        groupId: "group-1",
        specTaskId: "T001",
        dependsOn: [],
        createdAt: "2026-10-15T08:00:00Z",
        prNumber: 8,
        repo: OTHER_REPO,
      }),
      taskRow({
        id: TASK_DEPENDENT,
        groupId: "group-1",
        specTaskId: "T002",
        dependsOn: ["T001"],
        createdAt: "2026-10-15T08:05:00Z",
        prNumber: 7,
        repo: OTHER_REPO,
      }),
    ];
    const world = buildWorld(pulls, tasks);

    await runBlockedReason(mergedEvent(7), world.deps);

    const payloads = world.audit.entries.map(
      (entry) => entry.payload as { prNumber: number; dependsOn: string[] },
    );

    expect(payloads.map((payload) => payload.prNumber)).toEqual([7]);
    expect(payloads.flatMap((payload) => payload.dependsOn)).toEqual([]);
  });
});

interface TaskRowInput {
  id: string;
  groupId: string;
  specTaskId: string;
  dependsOn: string[];
  createdAt: string;
  prNumber: number;
  repo?: string;
}

function buildWorld(
  pulls: PullRef[],
  tasks: ReturnType<typeof taskRow>[],
  overrides: Partial<BlockedReasonProject> = {},
) {
  const audit = new InMemoryAudit();
  const reasons = new InMemoryPrBlockedReasons();
  const thread = new InMemoryCommentThread();
  const store = new InMemoryTaskStore(tasks);
  const queue = new InMemoryTaskQueue(tasks);
  const ordering = createDependencyPort(store, queue);
  const deps: BlockedReasonDeps = {
    appLogin: async () => LORE,
    reasons,
    project: async (repo) => ({
      pulls: {
        get: async (number) =>
          pulls.find((candidate) => candidate.number === number) ?? null,
        list: async () =>
          pulls.filter((candidate) => candidate.state === "open"),
        getMergeability: async () => ({
          mergeable: true,
          state: "clean",
        }),
        getBranchRule: async () => ({
          requiredApprovals: 0,
          codeOwnersReview: false,
          requiredChecks: [],
        }),
        listChecks: async () => [],
        ciConclusion: async () => "success",
        listReviews: async () => [],
        listFiles: async () => [],
      },
      repo: { read: async () => null },
      issues: thread,
      audit: new Audit(repo, audit),
      taskIssue: async () => null,
      autoMergeOn: async () => false,
      ...ordering,
      ...overrides,
    }),
  };

  return { deps, audit };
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
    ...fields,
  };
}

function taskRow({
  id,
  groupId,
  specTaskId,
  dependsOn,
  createdAt,
  prNumber,
  repo = REPO,
}: TaskRowInput) {
  return {
    id,
    target_repo: repo,
    task_group_id: groupId,
    created_at: createdAt,
    pr_number: prNumber,
    context_bundle: { spec_task_id: specTaskId, depends_on: dependsOn },
  };
}

function mergedEvent(prNumber: number): ReasonEvent {
  return {
    name: "github.pull_request.closed",
    params: { repo: REPO, pr_number: prNumber, merged: true },
  };
}
