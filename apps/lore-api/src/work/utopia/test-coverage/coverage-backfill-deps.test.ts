import { describe, it, expect } from "vitest";
import { reportWithHistory } from "@re-cinq/lore-shared/project/test-reports/report-history.js";
import type { TestReportRow } from "@re-cinq/lore-shared/project/test-reports/test-reports-port.js";
import { latestRunOf } from "./coverage-backfill-deps.js";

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
