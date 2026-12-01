import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { afterEach, describe, it, expect } from "vitest";
import { InMemoryAudit } from "@re-cinq/lore-shared/project/audit/audit-memory.js";
import { Audit } from "@re-cinq/lore-shared/project/audit/audit.js";
import { InMemoryPrBlockedReasons } from "@re-cinq/lore-shared/project/pr-blocked-reasons/pr-blocked-reasons-memory.js";
import type {
  CheckRun,
  CiConclusion,
  PullRef,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { InMemoryTaskQueue } from "@re-cinq/lore-shared/project/tasks/task-queue-memory.js";
import { InMemoryTaskStore } from "@re-cinq/lore-shared/project/tasks/task-store-memory.js";
import { armAutoMerge, useAutoMergeArmer } from "../outbound/auto-merge-arm.js";
import { createDependencyPort } from "../outbound/task-ordering.js";
import { InMemoryCommentThread } from "./comment-thread-memory.js";
import {
  runBlockedReason,
  type BlockedReasonDeps,
  type ReasonEvent,
} from "./station.js";

const REPO = "re-cinq/lore";
const LORE = "lore-app[bot]";
const TASK_7 = "00000000-0000-0000-0000-000000000007";
const TASK_8 = "00000000-0000-0000-0000-000000000008";
const TASK_9 = "00000000-0000-0000-0000-000000000009";
const TASK_10 = "00000000-0000-0000-0000-000000000010";

describe("Task-group PR creation ordering and arming on dependency merge", () => {
  afterEach(() => {
    useAutoMergeArmer(null);
  });

  it("blocks an independent task-group sibling by PR creation time rather than task creation time, while still honoring depends_on first", async () => {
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
      pullRef(9, {
        createdAt: "2026-10-15T10:05:00Z",
        body: `Explicitly depends on T010 despite earlier PR.

Lore-Task: ${TASK_9}`,
      }),
      pullRef(10, {
        createdAt: "2026-10-15T10:15:00Z",
        body: `Dependency for T009.

Lore-Task: ${TASK_10}`,
      }),
    ];
    const tasks = [
      taskRow({
        id: TASK_7,
        groupId: "group-1",
        specTaskId: "T001",
        dependsOn: [],
        createdAt: "2026-10-15T09:00:00Z",
        prNumber: 7,
      }),
      taskRow({
        id: TASK_8,
        groupId: "group-1",
        specTaskId: "T002",
        dependsOn: [],
        createdAt: "2026-10-15T10:00:00Z",
        prNumber: 8,
      }),
      taskRow({
        id: TASK_9,
        groupId: "group-2",
        specTaskId: "T009",
        dependsOn: ["T010"],
        createdAt: "2026-10-15T09:00:00Z",
        prNumber: 9,
      }),
      taskRow({
        id: TASK_10,
        groupId: "group-2",
        specTaskId: "T010",
        dependsOn: [],
        createdAt: "2026-10-15T10:00:00Z",
        prNumber: 10,
      }),
    ];
    const world = buildWorld({ pulls, tasks, autoMerge: false });

    await runBlockedReason(openedEvent(7), world.deps);
    await runBlockedReason(openedEvent(8), world.deps);
    await runBlockedReason(openedEvent(9), world.deps);

    expect({
      reason7: await world.reasons.current(REPO, 7),
      reason8: await world.reasons.current(REPO, 8),
      reason9: await world.reasons.current(REPO, 9),
    }).toEqual({
      reason7: { reason: "blocked_by_pr", detail: "8" },
      reason8: null,
      reason9: { reason: "blocked_by_pr", detail: "10" },
    });
  });

  it("arms auto-merge on a newly unblocked dependent PR when its dependency PR closes with merged: true and all other conditions hold, leaving dependents blocked by CI unarmed", async () => {
    const pulls = [
      pullRef(7, {
        createdAt: "2026-10-14T00:00:00Z",
        body: `Ready once 8 merges.

Lore-Task: ${TASK_7}`,
      }),
      pullRef(8, {
        createdAt: "2026-10-14T00:00:00Z",
        body: `Dependency PR.

Lore-Task: ${TASK_8}`,
      }),
      pullRef(9, {
        createdAt: "2026-10-14T00:00:00Z",
        body: `Still waiting on CI.

Lore-Task: ${TASK_9}`,
      }),
    ];
    const tasks = [
      taskRow({
        id: TASK_8,
        groupId: "group-1",
        specTaskId: "T001",
        dependsOn: [],
        createdAt: "2026-10-15T09:00:00Z",
        prNumber: 8,
      }),
      taskRow({
        id: TASK_7,
        groupId: "group-1",
        specTaskId: "T002",
        dependsOn: ["T001"],
        createdAt: "2026-10-15T10:00:00Z",
        prNumber: 7,
      }),
      taskRow({
        id: TASK_9,
        groupId: "group-1",
        specTaskId: "T003",
        dependsOn: ["T001"],
        createdAt: "2026-10-15T10:30:00Z",
        prNumber: 9,
      }),
    ];
    const world = buildWorld({
      pulls,
      tasks,
      autoMerge: true,
      pendingShas: new Set(["sha9"]),
      checks: new Map([
        ["sha7", [reviewApprovedCheck()]],
        ["sha9", [reviewApprovedCheck()]],
      ]),
    });

    await runBlockedReason(openedEvent(7), world.deps);
    await runBlockedReason(openedEvent(9), world.deps);

    pulls[1] = pullRef(8, {
      state: "closed",
      mergedAt: "2026-10-15T11:00:00Z",
      createdAt: "2026-10-14T00:00:00Z",
      body: `Dependency PR.

Lore-Task: ${TASK_8}`,
    });
    await runBlockedReason(
      {
        name: "github.pull_request.closed",
        params: { repo: REPO, pr_number: 8, merged: true },
      },
      world.deps,
    );

    expect({
      reason7: await world.reasons.current(REPO, 7),
      reason9: await world.reasons.current(REPO, 9),
      armed: world.armed,
    }).toEqual({
      reason7: null,
      reason9: { reason: "waiting_on_ci", detail: null },
      armed: [7],
    });
  });

  it("does not arm a dependent its dependency's merge unblocked when the repository's auto-merge loop is off", async () => {
    const scenario = dependencyScenario({ autoMerge: false });

    await runBlockedReason(openedEvent(7), scenario.world.deps);
    scenario.mergeDependency();
    await runBlockedReason(
      closedEvent(8, { merged: true }),
      scenario.world.deps,
    );

    expect({
      reason7: await scenario.world.reasons.current(REPO, 7),
      armed: scenario.world.armed,
    }).toEqual({ reason7: null, armed: [] });
  });

  it("does not arm a dependent when its dependency PR closes without merging", async () => {
    const scenario = dependencyScenario({ autoMerge: true });

    await runBlockedReason(openedEvent(7), scenario.world.deps);
    scenario.mergeDependency();
    await runBlockedReason(
      closedEvent(8, { merged: false }),
      scenario.world.deps,
    );
    await runBlockedReason(
      closedEvent(8, { merged: "true" }),
      scenario.world.deps,
    );

    expect(scenario.world.armed).toEqual([]);
  });

  it("does not arm a dependent that a second, still-open dependency PR keeps blocked", async () => {
    const scenario = dependencyScenario({
      autoMerge: true,
      secondDependency: true,
    });

    await runBlockedReason(openedEvent(7), scenario.world.deps);
    scenario.mergeDependency();
    await runBlockedReason(
      closedEvent(8, { merged: true }),
      scenario.world.deps,
    );

    expect({
      reason7: await scenario.world.reasons.current(REPO, 7),
      armed: scenario.world.armed,
    }).toEqual({
      reason7: { reason: "blocked_by_pr", detail: "10" },
      armed: [],
    });
  });

  it("unblocks and arms an independent sibling ordered by PR creation time when the earlier PR merges despite an older task creation time", async () => {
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
    const tasks = [
      taskRow({
        id: TASK_7,
        groupId: "group-1",
        specTaskId: "T001",
        dependsOn: [],
        createdAt: "2026-10-15T09:00:00Z",
        prNumber: 7,
      }),
      taskRow({
        id: TASK_8,
        groupId: "group-1",
        specTaskId: "T002",
        dependsOn: [],
        createdAt: "2026-10-15T10:00:00Z",
        prNumber: 8,
      }),
    ];
    const world = buildWorld({
      pulls,
      tasks,
      autoMerge: true,
      checks: new Map([["sha7", [reviewApprovedCheck()]]]),
    });

    await runBlockedReason(openedEvent(7), world.deps);
    expect(await world.reasons.current(REPO, 7)).toEqual({
      reason: "blocked_by_pr",
      detail: "8",
    });

    pulls[1] = pullRef(8, {
      state: "closed",
      mergedAt: "2026-10-15T11:00:00Z",
      createdAt: "2026-10-15T10:15:00Z",
      body: `Newer task, older PR.

Lore-Task: ${TASK_8}`,
    });
    await runBlockedReason(closedEvent(8, { merged: true }), world.deps);

    expect({
      reason7: await world.reasons.current(REPO, 7),
      armed: world.armed,
    }).toEqual({ reason7: null, armed: [7] });
  });

  it("continues refreshing and arming other unblocked dependents when armAutoMerge fails for one dependent", async () => {
    const { world, mergeDependency } = twoDependentsScenario({
      armFailures: new Map([[7, "needs the lore-reviewer App"]]),
    });

    await runBlockedReason(openedEvent(7), world.deps);
    await runBlockedReason(openedEvent(9), world.deps);
    mergeDependency();
    const summary = await runBlockedReason(
      closedEvent(8, { merged: true }),
      world.deps,
    );

    expect({
      summary,
      reason7: await world.reasons.current(REPO, 7),
      reason9: await world.reasons.current(REPO, 9),
      armed: world.armed,
    }).toEqual({
      summary:
        "#8 closed; #8 merge audited; #7 clear; #7 auto-merge arming failed: Error: needs the lore-reviewer App; #9 clear; #9 auto-merge armed",
      reason7: null,
      reason9: null,
      armed: [9],
    });
  });

  it("arms dependent PR 9 and reports PR 7 failed when reading PR 7's blocked reason throws after its dependency PR 8 merges", async () => {
    const reasons = new ReasonsUnreadableOnceCleared(7);
    const { world, mergeDependency } = twoDependentsScenario({ reasons });

    await runBlockedReason(openedEvent(7), world.deps);
    await runBlockedReason(openedEvent(9), world.deps);
    mergeDependency();
    const summary = await runBlockedReason(
      closedEvent(8, { merged: true }),
      world.deps,
    );

    expect({ summary, armed: world.armed }).toEqual({
      summary:
        "#8 closed; #8 merge audited; #7 clear; #7 auto-merge arming failed: Error: blocked reason of #7 unreadable; #9 clear; #9 auto-merge armed",
      armed: [9],
    });
  });

  it("reports arming as failed when the approve-and-merge step refuses the PR", async () => {
    const { world, mergeDependency } = dependencyScenario({
      autoMerge: true,
      refusedStepReason: "needs the lore-reviewer App",
    });

    await runBlockedReason(openedEvent(7), world.deps);
    mergeDependency();
    const summary = await runBlockedReason(
      closedEvent(8, { merged: true }),
      world.deps,
    );

    expect({
      summary,
      reason7: await world.reasons.current(REPO, 7),
      armed: world.armed,
    }).toEqual({
      summary:
        "#8 closed; #8 merge audited; #7 clear; #7 auto-merge arming failed: Error: needs the lore-reviewer App",
      reason7: null,
      armed: [],
    });
  });
});

interface DependencyScenarioOptions {
  autoMerge: boolean;
  secondDependency?: boolean;
  refusedStepReason?: string;
}

function dependencyScenario({
  autoMerge,
  secondDependency = false,
  refusedStepReason,
}: DependencyScenarioOptions) {
  const dependencyBody = `Dependency PR.

Lore-Task: ${TASK_8}`;
  const pulls = [
    pullRef(7, {
      createdAt: "2026-10-14T00:00:00Z",
      body: `Ready once its dependencies merge.

Lore-Task: ${TASK_7}`,
    }),
    pullRef(8, { createdAt: "2026-10-14T00:00:00Z", body: dependencyBody }),
    ...(secondDependency
      ? [
          pullRef(10, {
            createdAt: "2026-10-14T00:00:00Z",
            body: `Second dependency PR.

Lore-Task: ${TASK_10}`,
          }),
        ]
      : []),
  ];
  const tasks = [
    taskRow({
      id: TASK_8,
      groupId: "group-1",
      specTaskId: "T001",
      dependsOn: [],
      createdAt: "2026-10-15T09:00:00Z",
      prNumber: 8,
    }),
    taskRow({
      id: TASK_7,
      groupId: "group-1",
      specTaskId: "T002",
      dependsOn: secondDependency ? ["T001", "T004"] : ["T001"],
      createdAt: "2026-10-15T10:00:00Z",
      prNumber: 7,
    }),
    ...(secondDependency
      ? [
          taskRow({
            id: TASK_10,
            groupId: "group-1",
            specTaskId: "T004",
            dependsOn: [],
            createdAt: "2026-10-15T08:00:00Z",
            prNumber: 10,
          }),
        ]
      : []),
  ];
  const world = buildWorld({
    pulls,
    tasks,
    autoMerge,
    checks: new Map([["sha7", [reviewApprovedCheck()]]]),
    armFailures:
      refusedStepReason === undefined
        ? new Map()
        : new Map([[7, refusedStepReason]]),
  });
  const mergeDependency = () => {
    pulls[1] = pullRef(8, {
      state: "closed",
      mergedAt: "2026-10-15T11:00:00Z",
      createdAt: "2026-10-14T00:00:00Z",
      body: dependencyBody,
    });
  };

  return { world, mergeDependency };
}

class ReasonsUnreadableOnceCleared extends InMemoryPrBlockedReasons {
  private cleared = false;

  constructor(private readonly unreadablePr: number) {
    super();
  }

  override async current(repo: string, prNumber: number) {
    enforceTrue(
      !(this.cleared && prNumber === this.unreadablePr),
      Error,
      `blocked reason of #${prNumber} unreadable`,
    );

    return super.current(repo, prNumber);
  }

  override async clear(repo: string, prNumber: number): Promise<void> {
    await super.clear(repo, prNumber);
    this.cleared ||= prNumber === this.unreadablePr;
  }
}

interface TwoDependentsOptions {
  armFailures?: ReadonlyMap<number, string>;
  reasons?: InMemoryPrBlockedReasons;
}

function twoDependentsScenario({ armFailures, reasons }: TwoDependentsOptions) {
  const dependencyBody = `Dependency PR.

Lore-Task: ${TASK_8}`;
  const pulls = [
    pullRef(7, {
      createdAt: "2026-10-14T00:00:00Z",
      body: `First dependent PR.

Lore-Task: ${TASK_7}`,
    }),
    pullRef(8, { createdAt: "2026-10-14T00:00:00Z", body: dependencyBody }),
    pullRef(9, {
      createdAt: "2026-10-14T00:00:00Z",
      body: `Second dependent PR.

Lore-Task: ${TASK_9}`,
    }),
  ];
  const tasks = [
    taskRow({
      id: TASK_8,
      groupId: "group-1",
      specTaskId: "T001",
      dependsOn: [],
      createdAt: "2026-10-15T09:00:00Z",
      prNumber: 8,
    }),
    taskRow({
      id: TASK_7,
      groupId: "group-1",
      specTaskId: "T002",
      dependsOn: ["T001"],
      createdAt: "2026-10-15T10:00:00Z",
      prNumber: 7,
    }),
    taskRow({
      id: TASK_9,
      groupId: "group-1",
      specTaskId: "T003",
      dependsOn: ["T001"],
      createdAt: "2026-10-15T10:30:00Z",
      prNumber: 9,
    }),
  ];
  const world = buildWorld({
    pulls,
    tasks,
    autoMerge: true,
    armFailures,
    reasons,
    checks: new Map([
      ["sha7", [reviewApprovedCheck()]],
      ["sha9", [reviewApprovedCheck()]],
    ]),
  });
  const mergeDependency = () => {
    pulls[1] = pullRef(8, {
      state: "closed",
      mergedAt: "2026-10-15T11:00:00Z",
      createdAt: "2026-10-14T00:00:00Z",
      body: dependencyBody,
    });
  };

  return { world, mergeDependency };
}

function closedEvent(
  prNumber: number,
  closing: { merged: unknown },
): ReasonEvent {
  return {
    name: "github.pull_request.closed",
    params: { repo: REPO, pr_number: prNumber, ...closing },
  };
}

interface WorldOptions {
  pulls: PullRef[];
  tasks: ReturnType<typeof taskRow>[];
  autoMerge: boolean;
  pendingShas?: Set<string>;
  checks?: Map<string, CheckRun[]>;
  armFailures?: ReadonlyMap<number, string>;
  reasons?: InMemoryPrBlockedReasons;
}

function buildWorld({
  pulls,
  tasks,
  autoMerge,
  pendingShas = new Set<string>(),
  checks = new Map<string, CheckRun[]>(),
  armFailures = new Map<number, string>(),
  reasons = new InMemoryPrBlockedReasons(),
}: WorldOptions) {
  const audit = new InMemoryAudit();
  const thread = new InMemoryCommentThread();
  const store = new InMemoryTaskStore(tasks);
  const queue = new InMemoryTaskQueue(tasks);
  const ordering = createDependencyPort(store, queue);
  const armed = wireTestArmer(armFailures);
  const deps: BlockedReasonDeps = {
    appLogin: async () => LORE,
    reasons,
    project: async (repo) => {
      const project = {
        pulls: {
          get: async (number: number) =>
            pulls.find((candidate) => candidate.number === number) ?? null,
          list: async () =>
            pulls.filter((candidate) => candidate.state === "open"),
          getMergeability: async () => ({
            mergeable: true,
            state: "clean" as const,
          }),
          getBranchRule: async () => ({
            requiredApprovals: 0,
            codeOwnersReview: false,
            requiredChecks: [],
          }),
          listChecks: async (ref: string) => checks.get(ref) ?? [],
          ciConclusion: async (ref: string): Promise<CiConclusion> =>
            pendingShas.has(ref) ? "pending" : "success",
          listReviews: async () => [],
          listFiles: async () => [],
          listReviewThreads: async () => [],
        },
        repo: { read: async () => null },
        issues: thread,
        audit: new Audit(repo, audit),
        taskIssue: async () => null,
        autoMergeOn: async () => autoMerge,
        ...ordering,
        armAutoMerge: (prNumber: number) => armAutoMerge(repo, prNumber),
      };

      return project;
    },
  };

  return { deps, reasons, armed };
}

function wireTestArmer(armFailures: ReadonlyMap<number, string>): number[] {
  const armed: number[] = [];

  useAutoMergeArmer(async (_repo, prNumber) => {
    const refusal = armFailures.get(prNumber);

    if (refusal !== undefined) {
      return { outcome: "failed", reason: refusal };
    }
    armed.push(prNumber);

    return { outcome: "success", state: "armed" };
  });

  return armed;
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

interface TaskRowInput {
  id: string;
  groupId: string;
  specTaskId: string;
  dependsOn: string[];
  createdAt: string;
  prNumber: number;
}

function taskRow({
  id,
  groupId,
  specTaskId,
  dependsOn,
  createdAt,
  prNumber,
}: TaskRowInput) {
  return {
    id,
    target_repo: REPO,
    task_group_id: groupId,
    created_at: createdAt,
    pr_number: prNumber,
    context_bundle: { spec_task_id: specTaskId, depends_on: dependsOn },
  };
}

function reviewApprovedCheck(): CheckRun {
  return {
    id: 1,
    name: "lore/code-review",
    status: "completed",
    conclusion: "success",
  };
}

function openedEvent(prNumber: number): ReasonEvent {
  return {
    name: "github.pull_request.opened",
    params: { repo: REPO, pr_number: prNumber },
  };
}
