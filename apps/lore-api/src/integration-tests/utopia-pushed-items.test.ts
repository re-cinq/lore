import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import pg from "pg";
import { PgMirroredDocRecords } from "@re-cinq/lore-shared/project/trace/mirrored-docs-pg.js";
import { PgTestReports } from "@re-cinq/lore-shared/project/test-reports/test-reports-pg.js";
import { tombstoneTestFiles } from "@re-cinq/lore-shared/utopia/mirror-test-report.js";
import {
  forgetOwedSweep,
  heldPaths,
  mirroredDocPaths,
  pendingTestTombstonePaths,
  oweSweep,
  owedSweepGeneration,
  pushedItemsFor,
  saveDocListing,
  savePushedItems,
} from "../outbound/utopia/pushed-items.js";
import { coverageLedger } from "../outbound/utopia/coverage-baseline.js";

const migration = (name: string) =>
  readFileSync(
    new URL(
      `../../../../deploy/chart/charts/ui-helm/migrations/${name}`,
      import.meta.url,
    ),
    "utf-8",
  );

const clearRows = async (pool: pg.Pool | undefined) => {
  await pool?.query(
    "DELETE FROM lore.utopia_pushed_items WHERE repo LIKE 'it-pushed/%'",
  );
  await pool?.query(
    "DELETE FROM pipeline.ingest_state WHERE repo LIKE 'it-pushed/%'",
  );
  await pool?.query(
    "DELETE FROM pipeline.test_reports WHERE repo LIKE 'it-pushed/%'",
  );
};

describe("lore.utopia_pushed_items", () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    pool = new pg.Pool({
      host: process.env.LORE_DB_HOST || "localhost",
      port: parseInt(process.env.LORE_DB_PORT || "5432"),
      database: process.env.LORE_DB_NAME || "lore",
      user: process.env.LORE_DB_USER || "lore",
      password: process.env.LORE_DB_PASSWORD || "test",
    });
    await pool.query(migration("0123_utopia_pushed_items.sql"));
    await pool.query(migration("0146_utopia_pushed_items_doc_listing.sql"));
    await pool.query(migration("0059_ingest_state.sql"));
    await pool.query(migration("0069_test_reports.sql"));
    await clearRows(pool);
  });

  afterAll(async () => {
    await clearRows(pool);
    await pool?.end();
  });

  it("reads the ids saved for it-pushed/Lore back as it-pushed/lore, and a second save replaces them", async () => {
    await savePushedItems(pool, "it-pushed/Lore", "specs/a/spec.md", [
      "stmt:specs/a/spec.md#0000",
      "stmt:specs/a/spec.md#0001",
    ]);
    await savePushedItems(pool, "it-pushed/lore", "specs/a/spec.md", [
      "stmt:specs/a/spec.md#0000",
    ]);

    expect({
      saved: await pushedItemsFor(pool, "it-pushed/lore", "specs/a/spec.md"),
      other: await pushedItemsFor(pool, "it-pushed/lore", "specs/b/spec.md"),
    }).toEqual({ saved: ["stmt:specs/a/spec.md#0000"], other: [] });
  });

  it("lists it-pushed/lore's spec with its pill and keeps its ids, lists no code key, and drops the spec once it is listed as deleted", async () => {
    const records = new PgMirroredDocRecords(pool);
    const pill = { status: "draft" as const, label: "Draft" };

    await savePushedItems(pool, "it-pushed/lore", "specs/c/spec.md", [
      "stmt:specs/c/spec.md#0000",
    ]);
    await saveDocListing(pool, "it-pushed/Lore", "specs/c/spec.md", {
      kind: "spec",
      status: pill,
    });
    await savePushedItems(pool, "it-pushed/lore", "code:src/c.ts", [
      "code:src/c.ts",
    ]);
    const listed = await records.listed("spec", "IT-pushed/lore");

    await saveDocListing(pool, "it-pushed/lore", "specs/c/spec.md", null);

    expect({
      listed,
      ids: await pushedItemsFor(pool, "it-pushed/lore", "specs/c/spec.md"),
      after: await records.listed("spec", "it-pushed/lore"),
    }).toEqual({
      listed: [
        { repo: "it-pushed/lore", path: "specs/c/spec.md", status: pill },
      ],
      ids: ["stmt:specs/c/spec.md#0000"],
      after: [],
    });
  });

  it("names it-pushed/gone's listed README.md and the unlisted adrs/ADR-1.md still holding a statement, not its test key or an emptied unlisted doc", async () => {
    const pill = { status: "draft" as const, label: "Draft" };

    await saveDocListing(pool, "it-pushed/gone", "README.md", {
      kind: "doc",
      status: null,
    });
    await savePushedItems(pool, "it-pushed/gone", "adrs/ADR-1.md", [
      "stmt:adrs/ADR-1.md#s:fr1",
    ]);
    await saveDocListing(pool, "it-pushed/gone", "specs/x/spec.md", {
      kind: "spec",
      status: pill,
    });
    await saveDocListing(pool, "it-pushed/gone", "specs/x/spec.md", null);
    await savePushedItems(pool, "it-pushed/gone", "test:src/a.test.ts", [
      "test:src/a.test.ts",
    ]);

    expect(await mirroredDocPaths(pool, "IT-pushed/Gone")).toEqual([
      "README.md",
      "adrs/ADR-1.md",
    ]);
  });

  it("keeps a sweep it-pushed/owed owes again while a retry runs, forgetting only the generation the retry swept for", async () => {
    await oweSweep(pool, "it-pushed/owed");
    const retried = await owedSweepGeneration(pool, "it-pushed/owed");

    await oweSweep(pool, "it-pushed/owed");
    await forgetOwedSweep(pool, "it-pushed/owed", retried ?? "");
    const owedAgain = await owedSweepGeneration(pool, "it-pushed/owed");

    await forgetOwedSweep(pool, "it-pushed/owed", owedAgain ?? "");

    expect([
      owedAgain !== null && owedAgain !== retried,
      await owedSweepGeneration(pool, "it-pushed/owed"),
    ]).toEqual([true, null]);
  });

  it("lists it-pushed/sweeps' document sweep:guide.md and leaves out only the reserved sweep:docs key", async () => {
    await saveDocListing(pool, "it-pushed/sweeps", "sweep:guide.md", {
      kind: "doc",
      status: null,
    });
    await oweSweep(pool, "it-pushed/sweeps");

    expect(await mirroredDocPaths(pool, "it-pushed/sweeps")).toEqual([
      "sweep:guide.md",
    ]);
  });

  it("holds it-pushed/Held's statement-less spec as a spec and the README under its specs/ only as a doc, and only the code: and test: files still holding their own ids, not the docs code:notes.md and test:listed.md or a deleted test:old.md's statements, read as IT-pushed/held", async () => {
    await saveDocListing(pool, "it-pushed/Held", "specs/a/spec.md", {
      kind: "spec",
      status: null,
    });
    await saveDocListing(pool, "it-pushed/held", "specs/README.md", {
      kind: "doc",
      status: null,
    });
    await saveDocListing(pool, "it-pushed/held", "specs/gone/spec.md", null);
    await oweSweep(pool, "it-pushed/held");
    await savePushedItems(pool, "it-pushed/held", "code:src/a.ts", [
      "code:src/a.ts",
    ]);
    await savePushedItems(pool, "it-pushed/held", "code:src/gone.ts", []);
    await savePushedItems(pool, "it-pushed/held", "test:src/a.test.ts", [
      "test:src/a.test.ts#l3",
    ]);
    await savePushedItems(pool, "it-pushed/held", "test:src/gone.test.ts", []);
    await saveDocListing(pool, "it-pushed/held", "code:notes.md", {
      kind: "doc",
      status: null,
    });
    await savePushedItems(pool, "it-pushed/held", "code:notes.md", [
      "stmt:code:notes.md#s:fr1",
    ]);
    await saveDocListing(pool, "it-pushed/held", "test:listed.md", {
      kind: "doc",
      status: null,
    });
    await savePushedItems(pool, "it-pushed/held", "test:listed.md", [
      "test:listed.md",
    ]);
    await savePushedItems(pool, "it-pushed/held", "test:old.md", [
      "stmt:test:old.md#0000",
    ]);

    expect({
      spec: await heldPaths(pool, "IT-pushed/held", "spec"),
      doc: await heldPaths(pool, "IT-pushed/held", "doc"),
      code: await heldPaths(pool, "IT-pushed/held", "code"),
      test: await heldPaths(pool, "IT-pushed/held", "test"),
    }).toEqual({
      spec: ["specs/a/spec.md"],
      doc: ["code:notes.md", "specs/README.md", "test:listed.md"],
      code: ["src/a.ts"],
      test: ["src/a.test.ts"],
    });
  });

  it("leaves src/gone.test.ts, deleted while its tombstone failed, out of it-pushed/trace's newest run, its held test files and its documents, which keep the doc tombstone:test:notes.md, and lists it as a pending tombstone", async () => {
    const repo = "it-pushed/trace";

    await new PgTestReports(pool).upsertLatest({
      repo,
      commit: "c1",
      branch: "main",
      tests: [
        { id: "a", name: "adds", file: "src/a.test.ts" },
        { id: "g", name: "goes", file: "src/gone.test.ts" },
      ],
      outcomes: { a: true, g: true },
    });
    await savePushedItems(pool, repo, "test:src/a.test.ts", [
      "test:src/a.test.ts#l1",
    ]);
    await savePushedItems(pool, repo, "test:src/gone.test.ts", [
      "test:src/gone.test.ts#l1",
    ]);
    await saveDocListing(pool, repo, "tombstone:test:notes.md", {
      kind: "doc",
      status: null,
    });
    await tombstoneTestFiles(
      {
        push: async () => Promise.reject(new Error("utopia answered 503")),
        ledger: {
          pushedFor: (key) => pushedItemsFor(pool, repo, key),
          record: (key, ids) => savePushedItems(pool, repo, key, ids),
        },
        sweepMissing: async () => {},
      },
      ["src/gone.test.ts"],
    );
    const run = await new PgMirroredDocRecords(pool).latestRun(repo);

    expect({
      ran: run?.tests.map((test) => test.file),
      held: await heldPaths(pool, repo, "test"),
      docs: await mirroredDocPaths(pool, repo),
      pending: await pendingTestTombstonePaths(pool, "IT-pushed/Trace"),
    }).toEqual({
      ran: ["src/a.test.ts"],
      held: ["src/a.test.ts"],
      docs: ["tombstone:test:notes.md"],
      pending: ["src/gone.test.ts"],
    });
  });

  it("names src/b.ts, pushed while the report for commit aaa… was still being mirrored, among the moved files, and not src/old.ts pushed before", async () => {
    const ledger = coverageLedger(pool, "it-pushed/race", "a".repeat(40));

    await savePushedItems(pool, "it-pushed/race", "code:src/old.ts", [
      "code:src/old.ts",
    ]);
    await ledger.begin();
    await savePushedItems(pool, "it-pushed/race", "code:src/b.ts", [
      "code:src/b.ts",
    ]);
    await ledger.covered();
    await ledger.finish();

    expect(
      await new PgMirroredDocRecords(pool).coverageBaseline("it-pushed/race"),
    ).toMatchObject({ commit: "a".repeat(40), movedFiles: ["src/b.ts"] });
  });

  it("keeps the tests of docs/check.md in it-pushed/rows' newest run and leaves code:notes.md out of its moved files, as both rows are documents that only start like a file's key", async () => {
    const repo = "it-pushed/rows";

    await new PgTestReports(pool).upsertLatest({
      repo,
      commit: "c1",
      branch: "main",
      tests: [
        { id: "a", name: "adds", file: "src/a.test.ts" },
        { id: "c", name: "checks", file: "docs/check.md" },
      ],
      outcomes: { a: true, c: true },
    });
    await saveDocListing(pool, repo, "test:docs/check.md", {
      kind: "doc",
      status: null,
    });
    await savePushedItems(pool, repo, "code:notes.md", [
      "stmt:code:notes.md#s:fr1",
    ]);
    await savePushedItems(pool, repo, "code:src/a.ts", ["code:src/a.ts#run"]);
    await pool.query(
      "INSERT INTO pipeline.ingest_state (repo, kind, commit_sha) VALUES ($1, 'utopia-coverage', $2)",
      [repo, "d".repeat(40)],
    );
    const records = new PgMirroredDocRecords(pool);

    expect({
      ran: (await records.latestRun(repo))?.tests.map((test) => test.file),
      moved: (await records.coverageBaseline(repo)).movedFiles,
    }).toEqual({
      ran: ["src/a.test.ts", "docs/check.md"],
      moved: ["src/a.ts"],
    });
  });

  it("names every code file as moved when no time the mirroring of the baseline's report began is recorded", async () => {
    await savePushedItems(pool, "it-pushed/unproven", "code:src/old.ts", [
      "code:src/old.ts",
    ]);
    await pool.query(
      "INSERT INTO pipeline.ingest_state (repo, kind, commit_sha) VALUES ($1, 'utopia-coverage', $2)",
      ["it-pushed/unproven", "c".repeat(40)],
    );

    expect(
      await new PgMirroredDocRecords(pool).coverageBaseline(
        "it-pushed/unproven",
      ),
    ).toMatchObject({ movedFiles: ["src/old.ts"] });
  });
});
