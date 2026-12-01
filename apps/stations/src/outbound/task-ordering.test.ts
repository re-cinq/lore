import { describe, it, expect } from "vitest";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { InMemoryTaskQueue } from "@re-cinq/lore-shared/project/tasks/task-queue-memory.js";
import { InMemoryTaskStore } from "@re-cinq/lore-shared/project/tasks/task-store-memory.js";
import {
  createDependencyPort,
  dependentOpenPulls,
  type PullReader,
} from "./task-ordering.js";

const A = "00000000-0000-0000-0000-00000000000a";
const B = "00000000-0000-0000-0000-00000000000b";
const C = "00000000-0000-0000-0000-00000000000c";

describe("createDependencyPort sibling ordering", () => {
  it("orders independent siblings by PR creation time, not task creation time", async () => {
    const p = port({ [A]: 1, [B]: 2 });
    const reader = pulls({
      1: "2026-10-15T10:30:00Z",
      2: "2026-10-15T10:15:00Z",
    });

    expect(await p.getTaskDependsOn(A, reader)).toEqual([B]);
    expect(await p.getTaskDependsOn(B, reader)).toEqual([]);
  });

  it("falls back to task creation time when a sibling has no PR yet", async () => {
    const p = port({});

    expect(await p.getTaskDependsOn(B, pulls({}))).toEqual([A]);
    expect(await p.getTaskDependsOn(A)).toEqual([]);
  });

  it("finds a sibling ordered after a merged PR by PR creation time even when its task was created earlier", async () => {
    const p = port({ [A]: 1, [B]: 2 });
    const reader = pulls({
      1: "2026-10-15T10:30:00Z",
      2: "2026-10-15T10:15:00Z",
    });
    const open = [stubPull(1, A, "2026-10-15T10:30:00Z")];
    const closed = [{ number: 2, body: `Lore-Task: ${B}` }];

    const found = await dependentOpenPulls(p, open, closed, reader);

    expect(found.map((pr) => pr.number)).toEqual([1]);
  });

  it("reads each sibling PR once across dependent discovery and re-evaluation within one evaluation", async () => {
    const fixture = countingEvaluation();
    const open = [
      stubPull(1, A, "2026-10-15T10:20:00Z"),
      stubPull(3, C, "2026-10-15T10:30:00Z"),
    ];
    const closed = [{ number: 2, body: `Lore-Task: ${B}` }];

    const dependents = await dependentOpenPulls(
      fixture.port,
      open,
      closed,
      fixture.reader,
    );
    const depsA = await fixture.port.getTaskDependsOn(A, fixture.reader);
    const depsC = await fixture.port.getTaskDependsOn(C, fixture.reader);

    expect({
      dependentNumbers: dependents.map((pr) => pr.number),
      depsA,
      depsC,
      prReads: [...fixture.prReads].sort((left, right) => left - right),
      queueReads: [...fixture.queueReads].sort(),
    }).toEqual({
      dependentNumbers: [1, 3],
      depsA: [B],
      depsC: [B, A],
      prReads: [1, 2, 3],
      queueReads: [A, B, C],
    });
  });
});

function countingEvaluation() {
  const tasks = [
    row(A, "2026-10-15T09:00:00Z", "T1"),
    row(B, "2026-10-15T09:30:00Z", "T2"),
    row(C, "2026-10-15T10:00:00Z", "T3"),
  ];
  const prReads: number[] = [];
  const queueReads: string[] = [];
  const baseQueue = new InMemoryTaskQueue([
    { id: A, pr_number: 1 },
    { id: B, pr_number: 2 },
    { id: C, pr_number: 3 },
  ]);
  const created: Record<number, string> = {
    1: "2026-10-15T10:20:00Z",
    2: "2026-10-15T10:15:00Z",
    3: "2026-10-15T10:30:00Z",
  };

  return {
    prReads,
    queueReads,
    port: createDependencyPort(new InMemoryTaskStore(tasks), {
      prInfo: async (id) => {
        queueReads.push(id);

        return baseQueue.prInfo(id);
      },
    }),
    reader: {
      get: async (n: number) => {
        prReads.push(n);

        return created[n] ? { state: "open", createdAt: created[n] } : null;
      },
    },
  };
}

function port(prs: Record<string, number>) {
  const tasks = [
    row(A, "2026-10-15T09:00:00Z", "T1"),
    row(B, "2026-10-15T10:00:00Z", "T2"),
  ];

  return createDependencyPort(
    new InMemoryTaskStore(tasks),
    new InMemoryTaskQueue(
      tasks.map((t) => ({ id: t.id, pr_number: prs[t.id] ?? null })),
    ),
  );
}

function row(id: string, createdAt: string, spec: string) {
  return {
    id,
    task_group_id: "g",
    created_at: createdAt,
    context_bundle: { spec_task_id: spec, depends_on: [] },
  };
}

const pulls = (created: Record<number, string>): PullReader => ({
  get: async (n) =>
    created[n] ? { state: "open", createdAt: created[n] } : null,
});

function stubPull(number: number, taskId: string, createdAt: string): PullRef {
  return {
    repo: "re-cinq/lore",
    number,
    title: `PR ${number}`,
    branch: `lore/${number}`,
    state: "open",
    labels: [],
    url: `https://github.com/re-cinq/lore/pull/${number}`,
    createdAt,
    body: `Lore-Task: ${taskId}`,
  };
}
