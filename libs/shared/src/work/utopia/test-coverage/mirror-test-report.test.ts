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
