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

type Pushed = [commit: string, file: string, passed: boolean];

async function reportsOf(
  repo: string,
  pushes: Pushed[],
): Promise<InMemoryTestReports> {
  let tick = 0;
  const reports = new InMemoryTestReports({
    now: () => new Date(Date.UTC(2026, 10, 20, 10, 0, tick++)),
  });

  for (const [commit, file, passed] of pushes) {
    const id = `${file}::${commit}`;

    await reports.upsertLatest({
      repo,
      commit,
      branch: "main",
      tests: [{ id, name: "runs", file }],
      outcomes: { [id]: passed },
    });
  }

  return reports;
}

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
    expect(queries[0]).toMatchObject({
      sql: expect.stringMatching(/lore\.utopia_kind_sources .* kind = \$2/s),
      params: ["o/r", "docs"],
    });
  });

  it("reads the test-coverage source of o/r from lore.utopia_kind_sources", async () => {
    const queries: Query[] = [];
    const pool = poolAnswering(queries, () => [
      { kbId: "kb-1", sourceId: "src-cov" },
    ]);

    expect({
      source: await new PgMirroredDocRecords(pool).coverageSource("o/r"),
      params: queries[0].params,
    }).toEqual({
      source: { kbId: "kb-1", sourceId: "src-cov" },
      params: ["o/r", "test-coverage"],
    });
  });

  it("reads the item ids pushed under code:src/a.ts of o/r, and none for a key never pushed", async () => {
    const queries: Query[] = [];
    const pool = poolAnswering(queries, () =>
      queries.length === 1
        ? [{ ids: ["code:src/a.ts", "code:src/a.ts.2"] }]
        : [],
    );
    const records = new PgMirroredDocRecords(pool);

    expect([
      await records.itemIds("o/r", "code:src/a.ts"),
      await records.itemIds("o/r", "code:src/none.ts"),
      queries[0].params,
    ]).toEqual([
      ["code:src/a.ts", "code:src/a.ts.2"],
      [],
      ["o/r", "code:src/a.ts"],
    ]);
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
        anchoredAt: {},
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
        ? [{ file: "src/gone.test.ts", deleted: true }]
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

  it("keeps the failed result of src/old.test.ts, a test file the mirror holds, from the report 60 pushes before main's newest", async () => {
    const reports = await reportsOf("o/r", [
      ["old", "src/old.test.ts", false],
      ...Array.from({ length: 60 }, (_, n): Pushed => [
        `c${n}`,
        "src/a.test.ts",
        true,
      ]),
    ]);
    const pool = poolAnswering([], (sql) =>
      /test:%/.test(sql)
        ? [{ file: "src/old.test.ts", deleted: false }]
        : [{ branch: "main" }],
    );
    const run = await new PgMirroredDocRecords(pool, reports).latestRun("o/r");

    expect(run?.outcomes).toEqual({
      "src/a.test.ts::c59": true,
      "src/old.test.ts::old": false,
    });
  });

  it("hands on c1c1…, the full commit of the report that ran src/a.test.ts, as the commit its anchors were counted at", async () => {
    const reports = new InMemoryTestReports({
      now: () => new Date("2026-11-20T10:00:00Z"),
    });
    const pool = poolAnswering([], (sql) =>
      /test:%/.test(sql) ? [] : [{ branch: "main" }],
    );

    await reports.upsertLatest({
      repo: "o/r",
      commit: "c1".repeat(20),
      branch: "main",
      tests: [{ id: "t1", name: "counts", file: "src/a.test.ts" }],
      outcomes: { t1: true },
    });
    const run = await new PgMirroredDocRecords(pool, reports).latestRun("o/r");

    expect(run?.anchoredAt).toEqual({ "src/a.test.ts": "c1".repeat(20) });
  });

  it("reads the report CI posted for Acme/MyRepo when the trace asks for acme/myrepo", async () => {
    const reports = await reportsOf("Acme/MyRepo", [
      ["c1", "src/a.test.ts", true],
    ]);
    const pool = poolAnswering([], (sql) =>
      /test:%/.test(sql) ? [] : [{ branch: "main" }],
    );
    const run = await new PgMirroredDocRecords(pool, reports).latestRun(
      "acme/myrepo",
    );

    expect(run?.outcomes).toEqual({ "src/a.test.ts::c1": true });
  });

  it("reads the coverage commit of o/r the mirror recorded under utopia-coverage in pipeline.ingest_state", async () => {
    const queries: Query[] = [];
    const pool = poolAnswering(queries, (sql) =>
      /pipeline\.ingest_state/.test(sql)
        ? [
            {
              commit_sha: "c".repeat(40),
              updated_at: new Date("2026-11-24T10:00:00Z"),
            },
          ]
        : [],
    );

    expect({
      baseline: await new PgMirroredDocRecords(pool).coverageBaseline("o/r"),
      params: queries.map((query) => query.params),
    }).toEqual({
      baseline: {
        commit: "c".repeat(40),
        at: "2026-11-24T10:00:00.000Z",
        source: "utopia-mirror",
      },
      params: [["o/r", "utopia-coverage", "utopia-coverage-began"]],
    });
  });

  it("names src/a.ts among the moved files the baseline read answers beside the coverage commit", async () => {
    const pool = poolAnswering([], (sql) =>
      /lore\.utopia_pushed_items p/.test(sql)
        ? [
            {
              commit_sha: "c".repeat(40),
              updated_at: new Date("2026-11-24T10:00:00Z"),
              moved: ["src/a.ts"],
            },
          ]
        : [],
    );

    expect(
      await new PgMirroredDocRecords(pool).coverageBaseline("o/r"),
    ).toMatchObject({ commit: "c".repeat(40), movedFiles: ["src/a.ts"] });
  });

  it("reads no coverage commit for a repo the mirror never recorded one for", async () => {
    const pool = poolAnswering([], () => []);

    expect(
      await new PgMirroredDocRecords(pool).coverageBaseline("o/r"),
    ).toEqual({
      commit: null,
      at: null,
      source: "none",
    });
  });
});
