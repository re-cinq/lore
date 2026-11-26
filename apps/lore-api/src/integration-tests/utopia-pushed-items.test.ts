import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import pg from "pg";
import { PgMirroredDocRecords } from "@re-cinq/lore-shared/project/trace/mirrored-docs-pg.js";
import {
  forgetOwedSweep,
  mirroredDocPaths,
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

  it("names src/b.ts, pushed while the report for commit aaa… was still being mirrored, among the moved files, and not src/old.ts pushed before", async () => {
    const ledger = coverageLedger(pool, "it-pushed/race", "a".repeat(40));

    await savePushedItems(pool, "it-pushed/race", "code:src/old.ts", ["x"]);
    await ledger.begin();
    await savePushedItems(pool, "it-pushed/race", "code:src/b.ts", ["y"]);
    await ledger.covered();
    await ledger.finish();

    expect(
      await new PgMirroredDocRecords(pool).coverageBaseline("it-pushed/race"),
    ).toMatchObject({ commit: "a".repeat(40), movedFiles: ["src/b.ts"] });
  });

  it("names every code file as moved when no time the mirroring of the baseline's report began is recorded", async () => {
    await savePushedItems(pool, "it-pushed/unproven", "code:src/old.ts", ["x"]);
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
