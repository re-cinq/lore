import { describe, it, expect } from "vitest";
import {
  mirrorCodeFiles,
  sourceDefinitionsOf,
  tombstoneCodeFiles,
} from "./mirror-code.js";
import { MAX_CODE_FILE_CHARS } from "../../spec-trace/project-code-file.js";
import { relation, type PushItem } from "../../../domain/utopia/statements.js";
import type { PushAction } from "../../../outbound/utopia/utopia-client.js";

class MemoryLedger {
  readonly byKey = new Map<string, string[]>();
  sweeps = 0;

  async pushedFor(key: string): Promise<string[]> {
    return this.byKey.get(key) ?? [];
  }

  async record(key: string, externalIds: string[]): Promise<void> {
    this.byKey.set(key, externalIds);
  }
}

function pushClient(answer: PushAction, ledger = new MemoryLedger()) {
  const pushed: PushItem[] = [];

  return {
    pushed,
    ledger,
    sweepMissing: async () => {
      ledger.sweeps += 1;
    },
    push: async (candidate: PushItem) => {
      pushed.push(candidate);

      return { action: answer };
    },
  };
}

const RUNNER = [
  'import { nextTransition } from "./transition.js";',
  "",
  "export function advance(state: number) {",
  "  return nextTransition(state);",
  "}",
].join("\n");

describe("mirrorCodeFiles", () => {
  it("pushes code:src/runner.ts with advance referencing src/transition.ts#nextTransition and skips a file past MAX_CODE_FILE_CHARS", async () => {
    const client = pushClient("created");
    const outcome = await mirrorCodeFiles(client, {
      repo: "re-cinq/lore",
      files: [
        { path: "src/runner.ts", content: RUNNER },
        { path: "src/huge.ts", content: "x".repeat(MAX_CODE_FILE_CHARS + 1) },
      ],
    });
    const references = client.pushed.flatMap((pushed) =>
      "s" in pushed ? pushed.s.filter((row) => row[2] === "references") : [],
    );

    expect({
      outcome,
      ids: client.pushed.map((pushed) => pushed.externalId),
      references,
    }).toEqual({
      outcome: { items: 1, created: 1, updated: 0, unchanged: 0, failed: [] },
      ids: ["code:src/runner.ts"],
      references: [
        relation(
          "re-cinq/lore:src/runner.ts#advance",
          "references",
          "re-cinq/lore:src/transition.ts#nextTransition",
        ),
      ],
    });
  });
});

describe("mirrorCodeFiles with a ledger", () => {
  it("records code:src/runner.ts and its parts in the ledger and tombstones the part dropped since the last push", async () => {
    const ledger = new MemoryLedger();

    ledger.byKey.set("code:src/runner.ts", [
      "code:src/runner.ts",
      "code:src/runner.ts.2",
    ]);
    const client = pushClient("updated", ledger);

    await mirrorCodeFiles(client, {
      repo: "re-cinq/lore",
      files: [{ path: "src/runner.ts", content: RUNNER }],
    });

    expect({
      ids: client.pushed.map((pushed) => pushed.externalId),
      tombstoned: client.pushed.filter((pushed) => "deleted" in pushed),
      recorded: Object.fromEntries(ledger.byKey),
      sweeps: ledger.sweeps,
    }).toEqual({
      ids: ["code:src/runner.ts", "code:src/runner.ts.2"],
      tombstoned: [{ externalId: "code:src/runner.ts.2", deleted: true }],
      recorded: { "code:src/runner.ts": ["code:src/runner.ts"] },
      sweeps: 1,
    });
  });
});

describe("tombstoneCodeFiles", () => {
  it("pushes the ledgered parts and the code:<path> tombstone for each deleted source file, then sweeps once", async () => {
    const ledger = new MemoryLedger();

    ledger.byKey.set("code:src/gone.ts", [
      "code:src/gone.ts",
      "code:src/gone.ts.2",
    ]);
    const client = pushClient("marked_missing", ledger);

    await tombstoneCodeFiles(client, ["src/gone.ts", "src/old.ts"]);

    expect({
      pushed: client.pushed,
      recorded: Object.fromEntries(ledger.byKey),
      sweeps: ledger.sweeps,
    }).toEqual({
      pushed: [
        { externalId: "code:src/gone.ts", deleted: true },
        { externalId: "code:src/gone.ts.2", deleted: true },
        { externalId: "code:src/old.ts", deleted: true },
      ],
      recorded: { "code:src/gone.ts": [], "code:src/old.ts": [] },
      sweeps: 1,
    });
  });

  it("records a sweep as owed and still fails when the sweep after code:src/gone.ts's tombstone fails, its emptied row no longer listing the file for a retry", async () => {
    const ledger = new MemoryLedger();
    const owed: string[] = [];

    ledger.byKey.set("code:src/gone.ts", ["code:src/gone.ts"]);
    const tombstoned = tombstoneCodeFiles(
      {
        ...pushClient("marked_missing", ledger),
        sweepMissing: async () => {
          throw new Error("Utopia answered 503");
        },
        owedSweep: { owe: async () => void owed.push("owed") },
      },
      ["src/gone.ts"],
    );

    await expect(tombstoned).rejects.toThrow("Utopia answered 503");
    expect({ owed, recorded: Object.fromEntries(ledger.byKey) }).toEqual({
      owed: ["owed"],
      recorded: { "code:src/gone.ts": [] },
    });
  });
});

const CLASS_RUNNER = [
  "export class Runner {",
  "  step(state: number) { return state + 1; }",
  "}",
].join("\n");

const SOURCES: Record<string, string> = {
  "src/runner.ts": CLASS_RUNNER,
  "src/huge.ts": `export const big = 1;\n${"x".repeat(MAX_CODE_FILE_CHARS)}`,
  "src/empty.ts": "",
};

describe("sourceDefinitionsOf", () => {
  it("returns Runner at 1-3 and Runner.step at 2-2 for src/runner.ts, and nothing for a gone, oversized or empty file", async () => {
    const definitions = await sourceDefinitionsOf(
      async (path) => SOURCES[path] ?? null,
      ["src/runner.ts", "src/absent.ts", "src/huge.ts", "src/empty.ts"],
    );

    expect(definitions).toEqual(
      new Map([
        [
          "src/runner.ts",
          [
            { symbol: "Runner", start: 1, end: 3 },
            { symbol: "Runner.step", start: 2, end: 2 },
          ],
        ],
      ]),
    );
  });

  it("reads src/runner.ts once when the report covers it twice", async () => {
    const reads: string[] = [];

    await sourceDefinitionsOf(
      async (path) => {
        reads.push(path);

        return SOURCES[path] ?? null;
      },
      ["src/runner.ts", "src/runner.ts"],
    );

    expect(reads).toEqual(["src/runner.ts"]);
  });

  it("keeps Runner and Runner.step for src/runner.ts and leaves out src/broken.ts when its read rejects", async () => {
    const definitions = await sourceDefinitionsOf(
      async (path) =>
        path === "src/broken.ts"
          ? Promise.reject(new Error("GitHub 502"))
          : (SOURCES[path] ?? null),
      ["src/broken.ts", "src/runner.ts"],
    );

    expect([...definitions.keys()]).toEqual(["src/runner.ts"]);
  });

  it("reads no ninth file while one of the first eight is still being read, so at most eight texts are held at once", async () => {
    const paths = Array.from({ length: 9 }, (_, n) => `src/f${n}.ts`);
    const reads: string[] = [];
    let release = () => undefined as void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const done = sourceDefinitionsOf(async (path) => {
      reads.push(path);
      await (path === "src/f7.ts" ? held : undefined);

      return CLASS_RUNNER;
    }, paths);

    for (let tick = 0; tick < 20; tick += 1) {
      await Promise.resolve();
    }
    const whileHeld = [...reads];

    release();
    expect({ whileHeld, definitions: (await done).size }).toEqual({
      whileHeld: paths.slice(0, 8),
      definitions: 9,
    });
  });
});
