import { describe, it, expect } from "vitest";
import type { PgPool } from "../../memory-store.js";
import { InMemoryTestReports } from "../test-reports/test-reports-memory.js";
import { PgMirroredDocRecords } from "./mirrored-docs-pg.js";

interface Query {
  sql: string;
  params: unknown[];
}

const poolAnswering = (
  queries: Query[],
  answer: (sql: string) => Record<string, unknown>[],
): PgPool => ({
  query: async <T>(sql: string, params: unknown[] = []) => {
    queries.push({ sql, params });

    return { rows: answer(sql) as T[] };
  },
});

describe("PgMirroredDocRecords", () => {
  it("lists the specs of o/r by kind from lore.utopia_pushed_items, an unlisted status as null", async () => {
    const queries: Query[] = [];
    const pool = poolAnswering(queries, () => [
      {
        repo: "o/r",
        path: "specs/a/spec.md",
        status: { status: "draft", label: "Draft" },
      },
      { repo: "o/r", path: "specs/b/spec.md", status: null },
    ]);

    const listed = await new PgMirroredDocRecords(pool).listed("spec", "o/r");

    expect({ listed, params: queries[0].params }).toEqual({
      listed: [
        {
          repo: "o/r",
          path: "specs/a/spec.md",
          status: { status: "draft", label: "Draft" },
        },
        { repo: "o/r", path: "specs/b/spec.md", status: null },
      ],
      params: ["spec", "o/r"],
    });
    expect(queries[0].sql).toMatch(
      /FROM lore\.utopia_pushed_items\s+WHERE kind = \$1/,
    );
  });

  it("asks for the ADRs of every repo with a null repo", async () => {
    const queries: Query[] = [];

    await new PgMirroredDocRecords(poolAnswering(queries, () => [])).listed(
      "adr",
    );

    expect(queries[0].params).toEqual(["adr", null]);
  });

  it("reads the docs source of o/r from lore.utopia_kind_sources, and null for a repo with none", async () => {
    const queries: Query[] = [];
    const pool = poolAnswering(queries, () =>
      queries.length === 1 ? [{ kbId: "kb-1", sourceId: "src-docs" }] : [],
    );
    const records = new PgMirroredDocRecords(pool);

    expect([
      await records.docsSource("o/r"),
      await records.docsSource("o/none"),
    ]).toEqual([{ kbId: "kb-1", sourceId: "src-docs" }, null]);
    expect(queries[0].sql).toMatch(
      /lore\.utopia_kind_sources .* kind = 'docs'/s,
    );
  });

  it("reads the newest report of o/r's default branch trunk with its tests and outcomes, and none for a repo CI never reported", async () => {
    const reports = new InMemoryTestReports({
      now: () => new Date("2026-11-20T10:00:00Z"),
    });
    const pool = poolAnswering([], (sql) =>
      /test:%/.test(sql) ? [] : [{ branch: "trunk" }],
    );

    await reports.upsertLatest({
      repo: "o/r",
      commit: "c1",
      branch: "trunk",
      tests: [{ id: "t1", name: "counts", file: "src/a.test.ts" }],
      outcomes: { t1: false },
    });
    const records = new PgMirroredDocRecords(pool, reports);

    expect([
      await records.latestRun("o/r"),
      await records.latestRun("o/none"),
    ]).toEqual([
      {
        tests: [{ id: "t1", name: "counts", file: "src/a.test.ts" }],
        outcomes: { t1: false },
      },
      undefined,
    ]);
  });

  it("leaves out the tests of src/gone.test.ts, whose test row the mirror cleared when the file was deleted", async () => {
    const reports = new InMemoryTestReports({
      now: () => new Date("2026-11-20T10:00:00Z"),
    });
    const pool = poolAnswering([], (sql) =>
      /test:%/.test(sql)
        ? [{ file: "src/gone.test.ts" }]
        : [{ branch: "main" }],
    );

    await reports.upsertLatest({
      repo: "o/r",
      commit: "c1",
      branch: "main",
      tests: [
        { id: "t1", name: "counts", file: "src/a.test.ts" },
        { id: "t2", name: "was here", file: "src/gone.test.ts" },
      ],
      outcomes: { t1: true, t2: false },
    });
    const run = await new PgMirroredDocRecords(pool, reports).latestRun("o/r");

    expect(run?.tests).toEqual([
      { id: "t1", name: "counts", file: "src/a.test.ts" },
    ]);
  });
});
