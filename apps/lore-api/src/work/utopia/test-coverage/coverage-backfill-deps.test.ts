import { describe, it, expect } from "vitest";
import { reportWithHistory } from "@re-cinq/lore-shared/project/test-reports/report-history.js";
import type { TestReportRow } from "@re-cinq/lore-shared/project/test-reports/test-reports-port.js";
import type { Pool } from "pg";
import { parseEdgePhases } from "@re-cinq/lore-shared/utopia/edge-phases.js";
import {
  latestRunOf,
  fileMirrored,
  withMirror,
} from "./coverage-backfill-deps.js";

const A = "a".repeat(40);
const C = "c".repeat(40);

const row = (
  commit: string,
  file: string,
  ranAt: Record<string, string>,
): TestReportRow => ({
  id: commit,
  repo: "o/r",
  commit,
  branch: "main",
  tests: [{ id: `${file}::t`, name: "runs", file }],
  outcomes: { [`${file}::t`]: true },
  ranAt,
  receivedAt: new Date("2026-11-26T10:00:00Z"),
});

describe("latestRunOf", () => {
  it("takes the tests of src/a.test.ts and their run commit a…a from the one row it read, though CI replaced that report's part with src/c.test.ts at c…c meanwhile", async () => {
    const read = row("e".repeat(40), "src/a.test.ts", { "src/a.test.ts": A });
    const replaced = row("e".repeat(40), "src/c.test.ts", {
      "src/c.test.ts": C,
    });
    const reports = {
      latestForBranch: async () => read,
      withHistory: async (head: TestReportRow) => reportWithHistory(head, []),
      forCommitWithHistory: async () => replaced,
    };
    const run = await latestRunOf(reports, "o/r", "main");

    expect({
      files: run?.tests.map((test) => test.file),
      anchoredAt: run?.anchoredAt,
    }).toEqual({
      files: ["src/a.test.ts"],
      anchoredAt: { "src/a.test.ts": A },
    });
  });
});

describe("the mirror a coverage backfill writes through", () => {
  it("carries the edge writer and the phases of the test-coverage source, so a backfill leaves a moved relation out of the items as an ingest does", async () => {
    const phases = parseEdgePhases("covers:edges");
    const seen: unknown[] = [];

    await withMirror(
      {} as Pool,
      "o/r",
      async (deps) => {
        seen.push(deps.edges?.phases);

        return { items: 0, created: 0, updated: 0, unchanged: 0, failed: [] };
      },
      async () => ({
        push: async () => ({ action: "created" as const }),
        edges: {
          phases,
          putEdgeSet: async () => ({ result: "created" }),
          deleteEdgeSet: async () => ({ result: "deleted" }),
        },
      }),
    );

    expect(seen).toEqual([phases]);
  });
});

describe("whether a coverage backfill leaves a file as it is", () => {
  const ledger = (rows: Record<string, string[]>) => {
    const asked: string[][] = [];

    return {
      asked,
      read: async (paths: readonly string[]) => {
        asked.push([...paths]);

        return paths.map((path) => rows[path] ?? []);
      },
    };
  };
  const KEY = "test:src/a.test.ts";

  it("leaves a test file with items, or with set keys landed or open, as the report it lacks the covered lines of would drop its covers, and writes one that holds nothing, reading its rows at once", async () => {
    const reads: string[][][] = [];
    const held = async (rows: Record<string, string[]>) => {
      const one = ledger(rows);
      const answer = await fileMirrored(one.read, KEY);

      reads.push(one.asked);

      return answer;
    };

    expect({
      held: [
        await held({ [KEY]: ["test:src/a.test.ts#1"] }),
        await held({ [`/edge-sets:${KEY}`]: [`${KEY}>src/a.ts`] }),
        await held({ [`/edge-sets-open:${KEY}`]: [`${KEY}>src/b.ts`] }),
        await held({}),
      ],
      reads: reads.map((calls) => calls.length),
    }).toEqual({ held: [true, true, true, false], reads: [1, 1, 1, 1] });
  });

  it("asks only the item row for a source file", async () => {
    const code = ledger({});

    await fileMirrored(code.read, "code:src/a.ts");

    expect(code.asked).toEqual([["code:src/a.ts"]]);
  });
});
