import { describe, it, expect } from "vitest";
import { InMemoryAudit } from "@re-cinq/lore-shared/project/audit/audit-memory.js";
import { Audit } from "@re-cinq/lore-shared/project/audit/audit.js";
import { InMemoryPrBlockedReasons } from "@re-cinq/lore-shared/project/pr-blocked-reasons/pr-blocked-reasons-memory.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { InMemoryTaskQueue } from "@re-cinq/lore-shared/project/tasks/task-queue-memory.js";
import {
  InMemoryTaskStore,
  type SeedStoreTask,
} from "@re-cinq/lore-shared/project/tasks/task-store-memory.js";
import { createDependencyPort } from "../outbound/task-ordering.js";
import { InMemoryCommentThread } from "./comment-thread-memory.js";
import { runBlockedReason, type BlockedReasonDeps } from "./station.js";

const REPO = "re-cinq/lore";
const LORE = "lore-app[bot]";
const TASK_7 = "00000000-0000-0000-0000-000000000007";
const TASK_8 = "00000000-0000-0000-0000-000000000008";

describe("Task-group sibling resolution beyond 200 global tasks", () => {
  it("blocks and unblocks task-group siblings ordered by PR creation time even when more than 200 newer tasks exist in pipeline.tasks", async () => {
    const pulls = [
      pullRef(7, {
        createdAt: "2026-10-15T10:30:00Z",
        body: `Older task, newer PR.

Lore-Task: ${TASK_7}`,
      }),
      pullRef(8, {
        createdAt: "2026-10-15T10:15:00Z",
        body: `Newer task, older PR.

Lore-Task: ${TASK_8}`,
      }),
    ];
    const tasks: SeedStoreTask[] = [
      ...newerFillerTasks(205),
      {
        id: TASK_7,
        target_repo: REPO,
        task_group_id: "group-1",
        created_at: "2026-10-15T09:00:00Z",
        context_bundle: { spec_task_id: "T001", depends_on: [] },
      },
      {
        id: TASK_8,
        target_repo: REPO,
        task_group_id: "group-1",
        created_at: "2026-10-15T10:00:00Z",
        context_bundle: { spec_task_id: "T002", depends_on: [] },
      },
    ];
    const { deps, reasons } = blockedReasonWorld(pulls, tasks);

    await runBlockedReason(
      {
        name: "github.pull_request.opened",
        params: { repo: REPO, pr_number: 7 },
      },
      deps,
    );
    const blocked = await reasons.current(REPO, 7);

    pulls[1] = pullRef(8, {
      state: "closed",
      mergedAt: "2026-10-15T11:00:00Z",
      createdAt: "2026-10-15T10:15:00Z",
      body: `Newer task, older PR.

Lore-Task: ${TASK_8}`,
    });
    await runBlockedReason(
      {
        name: "github.pull_request.closed",
        params: { repo: REPO, pr_number: 8, merged: true },
      },
      deps,
    );
    const afterMerge = await reasons.current(REPO, 7);

    expect({ blocked, afterMerge }).toEqual({
      blocked: { reason: "blocked_by_pr", detail: "8" },
      afterMerge: null,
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

function blockedReasonWorld(pulls: PullRef[], tasks: SeedStoreTask[]) {
  const audit = new InMemoryAudit();
  const reasons = new InMemoryPrBlockedReasons();
  const thread = new InMemoryCommentThread();
  const store = new InMemoryTaskStore(tasks);
  const queue = new InMemoryTaskQueue([
    { id: TASK_7, pr_number: 7 },
    { id: TASK_8, pr_number: 8 },
  ]);
  const ordering = createDependencyPort(store, queue);
  const deps: BlockedReasonDeps = {
    appLogin: async () => LORE,
    reasons,
    project: async (repo) => ({
      pulls: {
        get: async (number) => pulls.find((p) => p.number === number) ?? null,
        list: async () => pulls.filter((p) => p.state === "open"),
        getMergeability: async () => ({ mergeable: true, state: "clean" }),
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
    }),
  };

  return { deps, reasons };
}
