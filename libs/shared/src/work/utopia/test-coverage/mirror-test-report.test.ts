import { describe, it, expect } from "vitest";
import { enforceTrue } from "../../../lib/enforce.js";
import {
  anchoredSpecsAt,
  anchoredSpecsIn,
  mirrorTestReport,
  tombstoneTestFiles,
} from "./mirror-test-report.js";
import type { PushItem } from "../../../domain/utopia/statements.js";
import type { MirrorDeps } from "../push-items.js";
import type { PushAction } from "../../../outbound/utopia/utopia-client.js";

const run = {
  repo: "re-cinq/lore",
  tests: [
    { id: "a1", name: "adds", file: "src/a.test.ts", startLine: 3 },
    { id: "a2", name: "subtracts", file: "src/a.test.ts", startLine: 9 },
    { id: "b1", name: "divides", file: "src/b.test.ts", startLine: 4 },
  ],
  results: [
    { id: "a1", passed: true, covered: [] },
    { id: "a2", passed: true, covered: [] },
    { id: "b1", passed: false, covered: [] },
  ],
};

function pushClient(answer: (pushed: PushItem) => PushAction) {
  const pushed: PushItem[] = [];

  return {
    pushed,
    push: async (candidate: PushItem) => {
      pushed.push(candidate);

      return { action: answer(candidate) };
    },
  };
}

const covering = {
  ...run,
  results: [
    {
      id: "a1",
      passed: true,
      covered: [{ file: "src/add.ts", startLine: 1, endLine: 4 }],
    },
    { id: "a2", passed: true, covered: [] },
    {
      id: "b1",
      passed: false,
      covered: [{ file: "src/div.ts", startLine: 2, endLine: 3 }],
    },
  ],
};

const COVERS_AS_EDGES = new Map([["covers", "edges"] as const]);

describe("mirrorTestReport with the edge route on", () => {
  it("pushes each test's head without its covers, its lines item without the ranges it covered, and one edge set per covered file after the file's items", async () => {
    const client = pushClient(() => "created");
    const order: string[] = [];
    const outcome = await mirrorTestReport(
      {
        ...withLedger({
          push: async (candidate) => {
            order.push(candidate.externalId);

            return client.push(candidate);
          },
        }),
        edges: {
          phases: COVERS_AS_EDGES,
          putEdgeSet: async (request) => {
            order.push(`edges ${request.set}`);

            return { result: "created" };
          },
          deleteEdgeSet: async () => ({ result: "created" }),
        },
      },
      covering,
    );
    const phrases = client.pushed.flatMap((pushedItem) =>
      "s" in pushedItem ? pushedItem.s.map((row) => row[2]) : [],
    );

    expect({
      covers: phrases.includes("covers"),
      ranges: phrases.includes("ranges"),
      order,
      outcome,
    }).toEqual({
      covers: false,
      ranges: false,
      order: [
        "test:src/a.test.ts#l3",
        "test:src/a.test.ts#l3.lines",
        "test:src/a.test.ts#f73f547f",
        "test:src/a.test.ts#f73f547f.lines",
        "edges test:src/a.test.ts>src/add.ts",
        "test:src/b.test.ts#l4",
        "test:src/b.test.ts#l4.lines",
        "edges test:src/b.test.ts>src/div.ts",
      ],
      outcome: { items: 8, created: 8, updated: 0, unchanged: 0, failed: [] },
    });
  });

  it("names a covered file whose edge set failed while the test file's items landed", async () => {
    const outcome = await mirrorTestReport(
      {
        ...withLedger(pushClient(() => "created")),
        edges: {
          phases: COVERS_AS_EDGES,
          putEdgeSet: async (request) => {
            enforceTrue(
              !request.set.startsWith("test:src/b.test.ts"),
              Error,
              "utopia answered 404: not found",
            );

            return { result: "unchanged" };
          },
          deleteEdgeSet: async () => ({ result: "unchanged" }),
        },
      },
      covering,
    );

    expect(outcome.failed).toEqual([
      "test:src/b.test.ts>src/div.ts: utopia answered 404: not found",
    ]);
  });
});

describe("tombstoneTestFiles with the edge route on", () => {
  it("deletes a deleted test file's edge sets after its items are tombstoned", async () => {
    const deleted: string[] = [];
    const deps = withLedger(pushClient(() => "marked_missing"));

    await deps.ledger.record("/edge-sets:test:src/a.test.ts", [
      "test:src/a.test.ts>src/add.ts",
    ]);
    await tombstoneTestFiles(
      {
        ...deps,
        edges: {
          phases: COVERS_AS_EDGES,
          putEdgeSet: async () => ({ result: "created" }),
          deleteEdgeSet: async (set) => {
            deleted.push(set);

            return { result: "updated" };
          },
        },
      },
      ["src/a.test.ts"],
    );

    expect(deleted).toEqual(["test:src/a.test.ts>src/add.ts"]);
  });
  it("passes the file's write lock check to the delete of a deleted test file's edge set", async () => {
    const checked: string[] = [];
    const deps = withLedger(pushClient(() => "marked_missing"));

    await deps.ledger.record("/edge-sets:test:src/a.test.ts", [
      "test:src/a.test.ts>src/add.ts",
    ]);
    await tombstoneTestFiles(
      {
        ...deps,
        ledger: {
          pushedFor: (key) => deps.ledger.pushedFor(key),
          record: (key, ids) => deps.ledger.record(key, ids),
          withTestFileWrite: (key, write) =>
            write(deps.ledger, async () => {
              checked.push(key);
            }),
        },
        edges: {
          phases: COVERS_AS_EDGES,
          putEdgeSet: async () => ({ result: "created" }),
          deleteEdgeSet: async (set, before) => {
            await before?.();
            checked.push(`deleted ${set}`);

            return { result: "updated" };
          },
        },
      },
      ["src/a.test.ts"],
    );

    expect(checked.slice(-2)).toEqual([
      "test:src/a.test.ts",
      "deleted test:src/a.test.ts>src/add.ts",
    ]);
  });
});

describe("mirrorTestReport", () => {
  it("pushes one item and one lines item per test and counts created and updated", async () => {
    const client = pushClient((candidate) =>
      candidate.externalId.startsWith("test:src/a.test.ts")
        ? "created"
        : "updated",
    );
    const outcome = await mirrorTestReport(withLedger(client), run);

    expect({
      outcome,
      ids: client.pushed.map((candidate) => candidate.externalId),
    }).toEqual({
      outcome: { items: 6, created: 4, updated: 2, unchanged: 0, failed: [] },
      ids: [
        "test:src/a.test.ts#l3",
        "test:src/a.test.ts#l3.lines",
        "test:src/a.test.ts#f73f547f",
        "test:src/a.test.ts#f73f547f.lines",
        "test:src/b.test.ts#l4",
        "test:src/b.test.ts#l4.lines",
      ],
    });
  });

  it("names the test whose push threw while the rest land", async () => {
    const client = pushClient(() => "created");
    const failing = {
      push: async (candidate: PushItem) => {
        enforceTrue(
          candidate.externalId !== "test:src/a.test.ts#l3",
          Error,
          "utopia answered 422: bad entity",
        );

        return client.push(candidate);
      },
    };
    const outcome = await mirrorTestReport(withLedger(failing), run);

    expect({
      outcome,
      ids: client.pushed.map((candidate) => candidate.externalId),
    }).toEqual({
      outcome: {
        items: 6,
        created: 5,
        updated: 0,
        unchanged: 0,
        failed: ["test:src/a.test.ts#l3: utopia answered 422: bad entity"],
      },
      ids: [
        "test:src/a.test.ts#l3.lines",
        "test:src/a.test.ts#f73f547f",
        "test:src/a.test.ts#f73f547f.lines",
        "test:src/b.test.ts#l4",
        "test:src/b.test.ts#l4.lines",
      ],
    });
  });
});

class MemoryLedger {
  readonly byPath = new Map<string, string[]>();
  sweeps = 0;

  async pushedFor(path: string): Promise<string[]> {
    return this.byPath.get(path) ?? [];
  }

  async record(path: string, externalIds: string[]): Promise<void> {
    this.byPath.set(path, externalIds);
  }
}

function failingOn(ledger: MemoryLedger, refused: string) {
  return {
    ...upkeptClient(ledger).deps,
    push: async (candidate: PushItem) => {
      enforceTrue(
        candidate.externalId !== refused,
        Error,
        "utopia answered 503",
      );

      return { action: "updated" as const };
    },
  };
}

function upkeptClient(ledger: MemoryLedger) {
  const client = pushClient(() => "created");

  return {
    client,
    deps: {
      push: client.push,
      ledger,
      sweepMissing: async () => {
        ledger.sweeps += 1;
      },
    },
  };
}

describe("mirrorTestReport with a ledger", () => {
  it("tombstones the former test:src/a.test.ts and test:src/a.test.ts.2 ids on the first push of per-test items", async () => {
    const ledger = new MemoryLedger();

    ledger.byPath.set("test:src/a.test.ts", [
      "test:src/a.test.ts",
      "test:src/a.test.ts.2",
    ]);
    const { client, deps } = upkeptClient(ledger);

    await mirrorTestReport(deps, run);

    expect(
      client.pushed
        .filter((candidate) => "deleted" in candidate)
        .map((candidate) => candidate.externalId),
    ).toEqual(["test:src/a.test.ts", "test:src/a.test.ts.2"]);
  });

  it("tombstones test:src/a.test.ts#deadbeef when the file no longer declares that test", async () => {
    const ledger = new MemoryLedger();

    ledger.byPath.set("test:src/a.test.ts", [
      "test:src/a.test.ts#deadbeef",
      "test:src/a.test.ts#l3",
    ]);
    const { client, deps } = upkeptClient(ledger);

    await mirrorTestReport(deps, run);

    expect(
      client.pushed
        .filter((candidate) => "deleted" in candidate)
        .map((candidate) => candidate.externalId),
    ).toEqual(["test:src/a.test.ts#deadbeef"]);
  });

  it("records the item ids pushed for each test file", async () => {
    const ledger = new MemoryLedger();
    const { deps } = upkeptClient(ledger);

    await mirrorTestReport(deps, run);

    expect(Object.fromEntries(ledger.byPath)).toEqual({
      "test:src/a.test.ts": [
        "test:src/a.test.ts#l3",
        "test:src/a.test.ts#l3.lines",
        "test:src/a.test.ts#f73f547f",
        "test:src/a.test.ts#f73f547f.lines",
      ],
      "test:src/b.test.ts": [
        "test:src/b.test.ts#l4",
        "test:src/b.test.ts#l4.lines",
      ],
    });
  });

  it("sweeps the source once after tombstoning a dropped part", async () => {
    const ledger = new MemoryLedger();

    ledger.byPath.set("test:src/a.test.ts", ["test:src/a.test.ts.2"]);
    ledger.byPath.set("test:src/b.test.ts", ["test:src/b.test.ts.2"]);
    const { deps } = upkeptClient(ledger);

    await mirrorTestReport(deps, run);

    expect(ledger.sweeps).toBe(1);
  });

  it("sweeps nothing when no part was dropped", async () => {
    const ledger = new MemoryLedger();
    const { deps } = upkeptClient(ledger);

    await mirrorTestReport(deps, run);

    expect(ledger.sweeps).toBe(0);
  });
});

describe("mirrorTestReport after a deletion whose tombstones failed", () => {
  it("takes the ids src/a.test.ts pushes again out of the ones left pending and clears src/b.test.ts's pending entry once all of them are live", async () => {
    const ledger = new MemoryLedger();

    ledger.byPath.set("/tombstone:test:src/a.test.ts", [
      "test:src/a.test.ts#l3",
      "test:src/a.test.ts",
    ]);
    ledger.byPath.set("/tombstone:test:src/b.test.ts", [
      "test:src/b.test.ts#l4",
    ]);

    await mirrorTestReport(upkeptClient(ledger).deps, run);

    expect({
      a: ledger.byPath.get("/tombstone:test:src/a.test.ts"),
      b: ledger.byPath.get("/tombstone:test:src/b.test.ts"),
    }).toEqual({ a: ["test:src/a.test.ts"], b: [] });
  });
});

describe("tombstoneTestFiles", () => {
  it("tombstones every id the ledger holds for a deleted test file plus the legacy file id and clears its row", async () => {
    const ledger = new MemoryLedger();

    ledger.byPath.set("test:src/gone.test.ts", [
      "test:src/gone.test.ts#deadbeef",
      "test:src/gone.test.ts#l9",
    ]);
    const { client, deps } = upkeptClient(ledger);

    const outcome = await tombstoneTestFiles(deps, [
      "src/gone.test.ts",
      "src/old.test.ts",
    ]);

    expect({
      outcome,
      pushed: client.pushed,
      ledger: Object.fromEntries(ledger.byPath),
      sweeps: ledger.sweeps,
    }).toEqual({
      outcome: { items: 4, created: 4, updated: 0, unchanged: 0, failed: [] },
      pushed: [
        { externalId: "test:src/gone.test.ts#deadbeef", deleted: true },
        { externalId: "test:src/gone.test.ts#l9", deleted: true },
        { externalId: "test:src/gone.test.ts", deleted: true },
        { externalId: "test:src/old.test.ts", deleted: true },
      ],
      ledger: { "test:src/gone.test.ts": [], "test:src/old.test.ts": [] },
      sweeps: 1,
    });
  });

  it("sweeps nothing when no test file is deleted", async () => {
    const ledger = new MemoryLedger();
    const { client, deps } = upkeptClient(ledger);

    await tombstoneTestFiles(deps, []);

    expect({ pushed: client.pushed, sweeps: ledger.sweeps }).toEqual({
      pushed: [],
      sweeps: 0,
    });
  });

  it("clears test:src/a.test.ts's row when only its legacy tombstone fails, keeping that id pending under /tombstone:test:src/a.test.ts, and leaves no pending row for src/b.test.ts", async () => {
    const ledger = new MemoryLedger();

    ledger.byPath.set("test:src/a.test.ts", ["test:src/a.test.ts#l3"]);
    ledger.byPath.set("test:src/b.test.ts", ["test:src/b.test.ts#l4"]);

    const outcome = await tombstoneTestFiles(
      failingOn(ledger, "test:src/a.test.ts"),
      ["src/a.test.ts", "src/b.test.ts"],
    );

    expect({
      failed: outcome.failed,
      ledger: Object.fromEntries(ledger.byPath),
    }).toEqual({
      failed: ["test:src/a.test.ts: utopia answered 503"],
      ledger: {
        "test:src/a.test.ts": [],
        "test:src/b.test.ts": [],
        "/tombstone:test:src/a.test.ts": ["test:src/a.test.ts"],
      },
    });
  });

  it("keeps the fallback tombstone of src/old.test.ts, a file with no ledger row, pending when its push fails", async () => {
    const ledger = new MemoryLedger();

    await tombstoneTestFiles(failingOn(ledger, "test:src/old.test.ts"), [
      "src/old.test.ts",
    ]);

    expect(Object.fromEntries(ledger.byPath)).toEqual({
      "test:src/old.test.ts": [],
      "/tombstone:test:src/old.test.ts": ["test:src/old.test.ts"],
    });
  });

  it("keeps test:src/a.test.ts pending when its push throws before it returns a promise", async () => {
    const ledger = new MemoryLedger();
    const deps = {
      ...upkeptClient(ledger).deps,
      push: (candidate: PushItem) => {
        enforceTrue(
          candidate.externalId !== "test:src/a.test.ts",
          Error,
          "socket closed",
        );

        return Promise.resolve({ action: "updated" as const });
      },
    };

    await tombstoneTestFiles(deps, ["src/a.test.ts"]);

    expect(ledger.byPath.get("/tombstone:test:src/a.test.ts")).toEqual([
      "test:src/a.test.ts",
    ]);
  });

  it("keeps test:src/a.test.ts pending when Utopia answers duplicate for its tombstone", async () => {
    const ledger = new MemoryLedger();
    const { deps } = upkeptClient(ledger);
    const duplicate = pushClient((candidate) =>
      candidate.externalId === "test:src/a.test.ts" ? "duplicate" : "updated",
    );

    const outcome = await tombstoneTestFiles(
      { ...deps, push: duplicate.push },
      ["src/a.test.ts"],
    );

    expect({
      failed: outcome.failed.length,
      pending: ledger.byPath.get("/tombstone:test:src/a.test.ts"),
    }).toEqual({ failed: 1, pending: ["test:src/a.test.ts"] });
  });

  it("records the sweep as owed and fails when the sweep after src/a.test.ts's tombstones answers 503", async () => {
    const ledger = new MemoryLedger();
    const owed: string[] = [];
    const deps = {
      ...upkeptClient(ledger).deps,
      sweepMissing: async () =>
        Promise.reject(new Error("utopia answered 503")),
      owedSweep: { owe: async () => void owed.push("owed") },
    };

    await expect(tombstoneTestFiles(deps, ["src/a.test.ts"])).rejects.toThrow(
      "utopia answered 503",
    );
    expect(owed).toEqual(["owed"]);
  });

  it("sweeps once for src/a.test.ts's landed tombstones when reading src/b.test.ts's ledger row fails, and fails", async () => {
    const ledger = new MemoryLedger();
    const { deps } = upkeptClient(ledger);
    const broken = {
      ...deps,
      ledger: {
        pushedFor: async (key: string) => {
          enforceTrue(key !== "test:src/b.test.ts", Error, "pool closed");

          return ledger.pushedFor(key);
        },
        record: (key: string, ids: string[]) => ledger.record(key, ids),
      },
    };

    await expect(
      tombstoneTestFiles(broken, ["src/a.test.ts", "src/b.test.ts"]),
    ).rejects.toThrow("pool closed");
    expect(ledger.sweeps).toBe(1);
  });

  it("retries the tombstone left pending for src/a.test.ts and forgets it once it lands", async () => {
    const ledger = new MemoryLedger();

    ledger.byPath.set("/tombstone:test:src/a.test.ts", [
      "test:src/a.test.ts#l3",
    ]);
    const { client, deps } = upkeptClient(ledger);

    await tombstoneTestFiles(deps, ["src/a.test.ts"]);

    expect({
      pushed: client.pushed.map((candidate) => candidate.externalId),
      ledger: Object.fromEntries(ledger.byPath),
    }).toEqual({
      pushed: ["test:src/a.test.ts", "test:src/a.test.ts#l3"],
      ledger: {
        "/tombstone:test:src/a.test.ts": [],
        "test:src/a.test.ts": [],
      },
    });
  });
});

function withLedger(client: { push: MirrorDeps["push"] }) {
  return {
    push: client.push,
    ledger: new MemoryLedger(),
    sweepMissing: async () => {},
  };
}

const ANCHORED = [
  { id: "a1", name: "adds", file: "src/a.test.ts", spec: "specs/a/spec.md#0" },
  {
    id: "a2",
    name: "subtracts",
    file: "src/a.test.ts",
    spec: ["specs/a/spec.md#0", "specs/gone/spec.md#3"],
  },
];

function readAtCommit(files: Record<string, string | Error>) {
  const asked: string[] = [];

  return {
    asked,
    read: async (path: string) => {
      asked.push(path);
      const held = files[path];

      if (held instanceof Error) {
        throw held;
      }

      return held ?? null;
    },
  };
}

describe("anchoredSpecsAt", () => {
  it("reads only the two anchored specs, once each, and leaves out the one the commit does not hold", async () => {
    const { asked, read } = readAtCommit({
      "specs/a/spec.md": "- FR1 — Adds.",
    });
    const specs = await anchoredSpecsAt(read, ANCHORED);

    expect({ asked, specs: [...specs] }).toEqual({
      asked: ["specs/a/spec.md", "specs/gone/spec.md"],
      specs: [["specs/a/spec.md", "- FR1 — Adds."]],
    });
  });

  it("throws when an anchored spec's read fails, as a rate limit or an outage does, so no test is pushed without its statements", async () => {
    const { read } = readAtCommit({
      "specs/a/spec.md": new Error("GitHub answered 503"),
    });

    await expect(anchoredSpecsAt(read, ANCHORED)).rejects.toThrow(
      "GitHub answered 503",
    );
  });
});

describe("anchoredSpecsIn", () => {
  it("reads the anchored specs at a full commit id and none at deadbeef, a short hex a branch or tag can be named", async () => {
    const refs: string[] = [];
    const files = {
      readStrict: async (path: string, ref: string) => {
        refs.push(ref);

        return `- FR1 — ${path}`;
      },
    };
    const full = "d".repeat(40);

    await anchoredSpecsIn(files, "deadbeef", ANCHORED);
    await anchoredSpecsIn(files, full, ANCHORED);

    expect(refs).toEqual([full, full]);
  });
});

describe("mirrorTestReport under a lock that reads the repository's states", () => {
  const underLock = async (
    began: ReadonlyMap<"covers", "drain" | "edges">,
    now: ReadonlyMap<"covers", "drain" | "edges">,
  ) => {
    const client = pushClient(() => "created");
    const sets: string[] = [];
    const ledger = new MemoryLedger();
    const lockLedger = Object.assign(ledger, { edgePhases: async () => now });

    await mirrorTestReport(
      {
        push: client.push,
        sweepMissing: async () => {},
        ledger: {
          pushedFor: (path: string) => ledger.pushedFor(path),
          record: (path: string, ids: string[]) => ledger.record(path, ids),
          withTestFileWrite: (_key, write) => write(lockLedger, async () => {}),
        },
        edges: {
          phases: began,
          putEdgeSet: async (request) => {
            sets.push(request.set);

            return { result: "created" };
          },
          deleteEdgeSet: async () => ({ result: "deleted" }),
        },
      },
      covering,
    );
    const phrases = client.pushed.flatMap((pushedItem) =>
      "s" in pushedItem ? pushedItem.s.map((row) => row[2]) : [],
    );

    return { sets, covers: phrases.includes("covers") };
  };

  it("writes a file's items and sets under the phases its lock reads, not those the push began with", async () => {
    expect({
      drainingThenWriting: await underLock(
        new Map([["covers", "drain"]]),
        COVERS_AS_EDGES,
      ),
      writingThenStatements: await underLock(COVERS_AS_EDGES, new Map()),
    }).toEqual({
      drainingThenWriting: {
        sets: [
          "test:src/a.test.ts>src/add.ts",
          "test:src/b.test.ts>src/div.ts",
        ],
        covers: false,
      },
      writingThenStatements: { sets: [], covers: true },
    });
  });
});
