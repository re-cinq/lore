import { describe, it, expect } from "vitest";
import {
  edgeSetOf,
  type Edge,
  type EdgeSetRequest,
} from "../../../domain/utopia/edges/edge-sets.js";
import { enforceTrue } from "../../../lib/enforce.js";
import {
  edgeSetsKeyOf,
  edgeSetsOpenKeyOf,
  edgeSetsSettled,
  writeEdgeSets,
} from "./write-edge-sets.js";

const edge = (n: number): Edge => ({
  subject: { name: `t${n}`, kind: "Test" },
  predicate: "covers",
  object: { name: `d${n}`, kind: "CodeDefinition" },
});

const TEST_KEY = "test:src/a.test.ts";
const A = edgeSetOf("test:src/a.test.ts>src/a.ts", [edge(1)]);
const B = edgeSetOf("test:src/a.test.ts>src/b.ts", [edge(2)]);

function memoryLedger(held: Record<string, string[]> = {}) {
  const rows = new Map(Object.entries(held));

  return {
    rows,
    pushedFor: async (key: string) => rows.get(key) ?? [],
    record: async (key: string, ids: string[]) => {
      rows.set(key, ids);
    },
  };
}

function utopia(fail: (set: string) => boolean = () => false) {
  const calls: string[] = [];
  let inFlight = 0;
  let most = 0;
  const answer = async (call: string, set: string) => {
    inFlight += 1;
    most = Math.max(most, inFlight);
    await Promise.resolve();
    calls.push(call);
    inFlight -= 1;
    enforceTrue(!fail(set), Error, "utopia answered 503: busy");

    return { result: "created" as const };
  };

  return {
    calls,
    most: () => most,
    putEdgeSet: (request: EdgeSetRequest) =>
      answer(`put ${request.set}`, request.set),
    deleteEdgeSet: (set: string) => answer(`delete ${set}`, set),
  };
}

describe("writing a test file's edge sets", () => {
  it("writes each set in one request, one at a time, deletes the sets the file no longer covers, and records the keys that stand", async () => {
    const ledger = memoryLedger({
      [edgeSetsKeyOf(TEST_KEY)]: [A.key, "test:src/a.test.ts>src/gone.ts"],
    });
    const deps = utopia();
    const outcome = await writeEdgeSets(deps, ledger, {
      key: TEST_KEY,
      plan: { sets: [A, B] },
    });

    expect({
      calls: deps.calls,
      most: deps.most(),
      recorded: ledger.rows.get(edgeSetsKeyOf(TEST_KEY)),
      outcome,
    }).toEqual({
      calls: [
        `put ${A.key}`,
        `put ${B.key}`,
        "delete test:src/a.test.ts>src/gone.ts",
      ],
      most: 1,
      recorded: [A.key, B.key],
      outcome: { items: 3, created: 3, updated: 0, unchanged: 0, failed: [] },
    });
  });

  it("names a set whose write failed and keeps its key, so the next push writes it again", async () => {
    const ledger = memoryLedger({
      [edgeSetsKeyOf(TEST_KEY)]: ["test:src/a.test.ts>src/gone.ts"],
    });
    const outcome = await writeEdgeSets(
      utopia((set) => set.endsWith("gone.ts")),
      ledger,
      { key: TEST_KEY, plan: { sets: [A] } },
    );

    expect({
      failed: outcome.failed,
      landed: ledger.rows.get(edgeSetsKeyOf(TEST_KEY)),
      open: ledger.rows.get(edgeSetsOpenKeyOf(TEST_KEY)),
      settled: await edgeSetsSettled(ledger, TEST_KEY),
    }).toEqual({
      failed: ["test:src/a.test.ts>src/gone.ts: utopia answered 503: busy"],
      landed: [A.key],
      open: ["-test:src/a.test.ts>src/gone.ts"],
      settled: false,
    });
  });

  it("records every set it will write or delete as open before its first request, and keeps open after it only the sets whose request failed", async () => {
    const ledger = memoryLedger({
      [edgeSetsKeyOf(TEST_KEY)]: ["test:src/a.test.ts>src/gone.ts"],
    });
    let openAtFirstRequest: string[] | undefined;
    const deps = {
      putEdgeSet: async () => {
        openAtFirstRequest ??= ledger.rows.get(edgeSetsOpenKeyOf(TEST_KEY));

        return { result: "created" as const };
      },
      deleteEdgeSet: async () => ({ result: "updated" as const }),
    };

    await writeEdgeSets(deps, ledger, {
      key: TEST_KEY,
      plan: { sets: [A, B] },
    });

    expect({
      openAtFirstRequest,
      landed: ledger.rows.get(edgeSetsKeyOf(TEST_KEY)),
      open: ledger.rows.get(edgeSetsOpenKeyOf(TEST_KEY)),
      settled: await edgeSetsSettled(ledger, TEST_KEY),
    }).toEqual({
      openAtFirstRequest: [A.key, B.key, "-test:src/a.test.ts>src/gone.ts"],
      landed: [A.key, B.key],
      open: [],
      settled: true,
    });
  });

  it("deletes a set that landed while the worker stopped before recording it, on the next write that no longer has it", async () => {
    const ledger = memoryLedger();
    const stopped = {
      ...ledger,
      record: async (key: string, ids: string[]) => {
        enforceTrue(
          key !== edgeSetsKeyOf(TEST_KEY) || ids.length === 0,
          Error,
          "the worker stopped",
        );
        await ledger.record(key, ids);
      },
    };

    await writeEdgeSets(utopia(), stopped, {
      key: TEST_KEY,
      plan: { sets: [A] },
    }).catch(() => undefined);
    const deps = utopia();

    await writeEdgeSets(deps, ledger, {
      key: TEST_KEY,
      plan: { sets: [] },
    });

    expect({
      calls: deps.calls,
      settled: await edgeSetsSettled(ledger, TEST_KEY),
    }).toEqual({ calls: [`delete ${A.key}`], settled: true });
  });

  it("keeps a set that landed before as landed, and open, when the write that replaces it fails", async () => {
    const ledger = memoryLedger({ [edgeSetsKeyOf(TEST_KEY)]: [A.key] });

    await writeEdgeSets(
      utopia((set) => set === A.key),
      ledger,
      { key: TEST_KEY, plan: { sets: [A, B] } },
    );

    expect({
      landed: ledger.rows.get(edgeSetsKeyOf(TEST_KEY)),
      open: ledger.rows.get(edgeSetsOpenKeyOf(TEST_KEY)),
    }).toEqual({ landed: [A.key, B.key], open: [A.key] });
  });

  it("keeps a set a new split renames until every part that replaces it landed, then deletes it", async () => {
    const ledger = memoryLedger({ [edgeSetsKeyOf(TEST_KEY)]: [A.key] });
    const part1 = edgeSetOf(`${A.key}#1/2`, [edge(1)]);
    const part2 = edgeSetOf(`${A.key}#2/2`, [edge(3)]);
    const plan = { sets: [part1, part2] };
    const busy = utopia((set) => set === part2.key);

    await writeEdgeSets(busy, ledger, { key: TEST_KEY, plan });
    const first = {
      calls: busy.calls,
      open: ledger.rows.get(edgeSetsOpenKeyOf(TEST_KEY)),
    };
    const free = utopia();

    await writeEdgeSets(free, ledger, { key: TEST_KEY, plan });

    expect({ first, then: free.calls }).toEqual({
      first: {
        calls: [`put ${part1.key}`, `put ${part2.key}`],
        open: [part2.key, `-${A.key}`],
      },
      then: [`put ${part1.key}`, `put ${part2.key}`, `delete ${A.key}`],
    });
  });

  it("still deletes the sets a file no longer has when Utopia refuses a set of the plan for good", async () => {
    const ledger = memoryLedger({
      [edgeSetsKeyOf(TEST_KEY)]: ["test:src/a.test.ts>src/gone.ts"],
    });
    const calls: string[] = [];
    const refusing = {
      putEdgeSet: async (request: EdgeSetRequest) => {
        calls.push(`put ${request.set}`);
        throw Object.assign(new Error("utopia answered 422: bad_lines"), {
          status: 422,
        });
      },
      deleteEdgeSet: async (set: string) => {
        calls.push(`delete ${set}`);

        return { result: "deleted" as const };
      },
    };

    await writeEdgeSets(refusing, ledger, {
      key: TEST_KEY,
      plan: { sets: [A] },
    });

    expect(calls).toEqual([
      `put ${A.key}`,
      "delete test:src/a.test.ts>src/gone.ts",
    ]);
  });

  it("holds back the deletes while Utopia refuses a set because an ontology import bound its relation's phrase again", async () => {
    const ledger = memoryLedger({
      [edgeSetsKeyOf(TEST_KEY)]: ["test:src/a.test.ts>src/gone.ts"],
    });
    const calls: string[] = [];
    const bound = {
      putEdgeSet: async (request: EdgeSetRequest) => {
        calls.push(`put ${request.set}`);
        throw Object.assign(
          new Error("utopia answered 422: predicate_phrase_bound"),
          { status: 422 },
        );
      },
      deleteEdgeSet: async (set: string) => {
        calls.push(`delete ${set}`);

        return { result: "deleted" as const };
      },
    };

    await writeEdgeSets(bound, ledger, { key: TEST_KEY, plan: { sets: [A] } });

    expect(calls).toEqual([`put ${A.key}`]);
  });

  it("deletes every set of a deleted test file", async () => {
    const ledger = memoryLedger({ [edgeSetsKeyOf(TEST_KEY)]: [A.key, B.key] });
    const deps = utopia();

    await writeEdgeSets(deps, ledger, {
      key: TEST_KEY,
      plan: { sets: [] },
    });

    expect({
      calls: deps.calls,
      recorded: ledger.rows.get(edgeSetsKeyOf(TEST_KEY)),
    }).toEqual({
      calls: [`delete ${A.key}`, `delete ${B.key}`],
      recorded: [],
    });
  });

  it("passes the file lock's check before each request", async () => {
    let checks = 0;
    const deps = {
      putEdgeSet: async (_: EdgeSetRequest, before?: () => Promise<void>) => {
        await before?.();

        return { result: "created" as const };
      },
      deleteEdgeSet: async () => ({ result: "created" as const }),
    };

    await writeEdgeSets(
      deps,
      memoryLedger(),
      { key: TEST_KEY, plan: { sets: [A, B] } },
      async () => {
        checks += 1;
      },
    );

    expect(checks).toBe(2);
  });
});
