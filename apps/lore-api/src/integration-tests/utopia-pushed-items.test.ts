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
  pushedItemsForPaths,
  recordOwedSweep,
  reposOwingSweep,
  saveDocListing,
  savePushedItems,
} from "../outbound/utopia/pushed-items.js";
import {
  coverageLedger,
  sealedReports,
} from "../outbound/utopia/coverage-baseline.js";
import { withdrawOwedPart } from "../transport/routes/ingest/ingest-report-mirror.js";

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

  it("lists it-pushed/edges' document guide.md and not the rows under a leading slash that hold its set keys, a test file's, and the phases it was written under", async () => {
    await saveDocListing(pool, "it-pushed/edges", "guide.md", {
      kind: "doc",
      status: null,
    });
    await savePushedItems(pool, "it-pushed/edges", "/edge-sets:doc:guide.md", [
      "doc:guide.md",
    ]);
    await savePushedItems(
      pool,
      "it-pushed/edges",
      "/edge-sets:test:src/a.test.ts",
      ["test:src/a.test.ts>src/a.ts"],
    );
    await savePushedItems(
      pool,
      "it-pushed/edges",
      "/edge-phases:doc:guide.md",
      ["validated_by:edges"],
    );

    expect(await mirroredDocPaths(pool, "it-pushed/edges")).toEqual([
      "guide.md",
    ]);
  });

  it("lists it-pushed/dates' document guide.md and not the row under a leading slash that keeps a pull request's last date", async () => {
    await saveDocListing(pool, "it-pushed/dates", "guide.md", {
      kind: "doc",
      status: null,
    });
    await savePushedItems(
      pool,
      "it-pushed/dates",
      "/tracker-date:statements:pull:7",
      ["0".repeat(64), "2026-12-11T19:12:36Z"],
    );

    expect(await mirroredDocPaths(pool, "it-pushed/dates")).toEqual([
      "guide.md",
    ]);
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

  it("keeps src/edges.test.ts, whose links are all edges so its test: row holds no item, in it-pushed/edgeonly's newest run and its held test files, and drops it once its edge sets are gone too", async () => {
    const repo = "it-pushed/edgeonly";
    const seen = async () => ({
      ran: (await new PgMirroredDocRecords(pool).latestRun(repo))?.tests.map(
        (test) => test.file,
      ),
      held: await heldPaths(pool, repo, "test"),
    });

    await new PgTestReports(pool).upsertLatest({
      repo,
      commit: "c1",
      branch: "main",
      tests: [{ id: "e", name: "edges", file: "src/edges.test.ts" }],
      outcomes: { e: true },
    });
    await savePushedItems(pool, repo, "test:src/edges.test.ts", []);
    await savePushedItems(pool, repo, "/edge-sets:test:src/edges.test.ts", [
      "test:src/edges.test.ts>src/a.ts",
    ]);
    const withSets = await seen();

    await savePushedItems(pool, repo, "/edge-sets:test:src/edges.test.ts", []);

    expect([withSets, await seen()]).toEqual([
      { ran: ["src/edges.test.ts"], held: ["src/edges.test.ts"] },
      { ran: [], held: [] },
    ]);
  });

  it("reads it-pushed/paths' rows for test:a, /edge-sets:test:a and a path with no row in the order asked", async () => {
    await savePushedItems(pool, "it-pushed/paths", "test:a", ["test:a#1"]);
    await savePushedItems(pool, "it-pushed/paths", "/edge-sets:test:a", ["k"]);

    expect(
      await pushedItemsForPaths(pool, "IT-pushed/Paths", [
        "/edge-sets:test:a",
        "test:none",
        "test:a",
      ]),
    ).toEqual([["k"], [], ["test:a#1"]]);
  });

  it("keeps it-pushed/newedges' src/new.test.ts, whose first edge writes all failed, in its newest run and its held test files", async () => {
    const repo = "it-pushed/newedges";

    await new PgTestReports(pool).upsertLatest({
      repo,
      commit: "c1",
      branch: "main",
      tests: [{ id: "n", name: "new", file: "src/new.test.ts" }],
      outcomes: { n: true },
    });
    await savePushedItems(pool, repo, "test:src/new.test.ts", []);
    await savePushedItems(pool, repo, "/edge-sets-open:test:src/new.test.ts", [
      "test:src/new.test.ts>src/a.ts",
    ]);

    expect({
      ran: (await new PgMirroredDocRecords(pool).latestRun(repo))?.tests.map(
        (test) => test.file,
      ),
      held: await heldPaths(pool, repo, "test"),
    }).toEqual({ ran: ["src/new.test.ts"], held: ["src/new.test.ts"] });
  });

  it("holds it-pushed/edgeopen's deleted src/gone.test.ts while the delete of one of its edge sets is still open, out of its newest run, and lets it go once nothing is open", async () => {
    const repo = "it-pushed/edgeopen";

    await new PgTestReports(pool).upsertLatest({
      repo,
      commit: "c1",
      branch: "main",
      tests: [{ id: "g", name: "goes", file: "src/gone.test.ts" }],
      outcomes: { g: true },
    });
    await savePushedItems(pool, repo, "test:src/gone.test.ts", []);
    await savePushedItems(pool, repo, "/edge-sets:test:src/gone.test.ts", []);
    await savePushedItems(pool, repo, "/edge-sets-open:test:src/gone.test.ts", [
      "-test:src/gone.test.ts>src/a.ts",
    ]);
    const open = {
      ran: (await new PgMirroredDocRecords(pool).latestRun(repo))?.tests.map(
        (test) => test.file,
      ),
      held: await heldPaths(pool, repo, "test"),
    };

    await savePushedItems(
      pool,
      repo,
      "/edge-sets-open:test:src/gone.test.ts",
      [],
    );

    expect([open, await heldPaths(pool, repo, "test")]).toEqual([
      { ran: [], held: ["src/gone.test.ts"] },
      [],
    ]);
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
  it("seals it-pushed/sealed's report ccc… while it owes a sweep, listed as sealed, and publishes it once the sweep is forgotten", async () => {
    const ledger = coverageLedger(pool, "it-pushed/sealed", "c".repeat(40));

    await ledger.begin();
    await ledger.covered();
    await recordOwedSweep(pool, "it-pushed/sealed");
    await ledger.finish();
    const sealed = (await sealedReports(pool)).filter(
      ({ repo }) => repo === "it-pushed/sealed",
    );

    await forgetOwedSweep(
      pool,
      "it-pushed/sealed",
      (await owedSweepGeneration(pool, "it-pushed/sealed"))!,
    );
    await ledger.finish();

    expect({
      sealed,
      published: (
        await new PgMirroredDocRecords(pool).coverageBaseline(
          "it-pushed/sealed",
        )
      )?.commit,
    }).toEqual({
      sealed: [{ repo: "it-pushed/sealed", commit: "c".repeat(40) }],
      published: "c".repeat(40),
    });
  });
  it("keeps the time it-pushed/again's report ccc… began when its part 1 is sent again while the report is pending", async () => {
    const ledger = coverageLedger(pool, "it-pushed/again", "c".repeat(40));
    const beganAt = async () =>
      (
        await pool.query(
          "SELECT updated_at FROM pipeline.ingest_state WHERE repo = 'it-pushed/again' AND kind = 'utopia-coverage-began'",
        )
      ).rows[0]?.updated_at?.getTime();

    await ledger.begin();
    const first = await beganAt();

    await new Promise((resolve) => setTimeout(resolve, 20));
    await ledger.begin();

    expect(await beganAt()).toBe(first);
  });

  it("publishes nothing for it-pushed/race's report ccc… when report ddd… begins just before the publish, and keeps ddd… pending", async () => {
    const newer = coverageLedger(pool, "it-pushed/race", "d".repeat(40));
    let raced = false;
    const racing = {
      query: async (sql: string, params?: unknown[]) => {
        const publishing =
          /^WITH held/.test(sql) || params?.[1] === "utopia-coverage";

        if (publishing && !raced) {
          raced = true;
          await newer.begin();
        }

        return pool.query(sql, params);
      },
    };
    const older = coverageLedger(pool, "it-pushed/race", "c".repeat(40));

    await older.begin();
    await older.covered();
    await coverageLedger(
      racing as never,
      "it-pushed/race",
      "c".repeat(40),
    ).finish();
    const { rows } = await pool.query(
      "SELECT kind, commit_sha FROM pipeline.ingest_state WHERE repo = 'it-pushed/race' AND kind IN ('utopia-coverage', 'utopia-coverage-pending')",
    );

    expect(rows).toEqual([
      { kind: "utopia-coverage-pending", commit_sha: "d".repeat(40) },
    ]);
  });

  it("lists it-pushed/owing among the repos owing a sweep until the sweep is forgotten", async () => {
    await recordOwedSweep(pool, "it-pushed/owing");
    const owing = (await reposOwingSweep(pool)).includes("it-pushed/owing");

    await forgetOwedSweep(
      pool,
      "it-pushed/owing",
      (await owedSweepGeneration(pool, "it-pushed/owing"))!,
    );

    expect({
      owing,
      after: (await reposOwingSweep(pool)).includes("it-pushed/owing"),
    }).toEqual({ owing: true, after: false });
  });
  it("withdraws it-pushed/given-up's report ccc…, the commit its report ran at, when its part is given up unsent", async () => {
    await coverageLedger(pool, "it-pushed/given-up", "c".repeat(40)).begin();

    await withdrawOwedPart(pool, {
      repo: "it-pushed/given-up",
      delta: { commit: "e".repeat(40), report: { commit: "c".repeat(40) } },
    });
    const { rows } = await pool.query(
      "SELECT kind FROM pipeline.ingest_state WHERE repo = 'it-pushed/given-up' AND kind = 'utopia-coverage-pending'",
    );

    expect(rows).toEqual([]);
  });
  it("withdraws it-pushed/overlap's commit ccc…, published while report ddd… began on another connection and waited for its pending row", async () => {
    const older = coverageLedger(pool, "it-pushed/overlap", "c".repeat(40));
    const held = await pool.connect();

    await older.begin();
    await older.covered();
    await held.query("BEGIN");
    await coverageLedger(
      held as never,
      "it-pushed/overlap",
      "c".repeat(40),
    ).finish();
    const newer = coverageLedger(
      pool,
      "it-pushed/overlap",
      "d".repeat(40),
    ).begin();

    await new Promise((resolve) => setTimeout(resolve, 200));
    await held.query("COMMIT");
    held.release();
    await newer;

    const { rows } = await pool.query(
      "SELECT kind, commit_sha FROM pipeline.ingest_state WHERE repo = 'it-pushed/overlap' AND kind IN ('utopia-coverage', 'utopia-coverage-pending')",
    );

    expect(rows).toEqual([
      { kind: "utopia-coverage-pending", commit_sha: "d".repeat(40) },
    ]);
  });
  it("names src/late.ts, mirrored after CI sent it-pushed/late's report aaa… and before the worker began it, among the moved files", async () => {
    const ledger = coverageLedger(pool, "it-pushed/late", "a".repeat(40));
    const { rows } = await pool.query<{ at: number }>(
      "SELECT (extract(epoch FROM now()) * 1000)::float8 - 60000 AS at",
    );
    const sentAt = rows[0].at;

    await savePushedItems(pool, "it-pushed/late", "code:src/late.ts", [
      "code:src/late.ts",
    ]);
    await ledger.begin(sentAt);
    await ledger.covered();
    await ledger.finish();

    expect(
      await new PgMirroredDocRecords(pool).coverageBaseline("it-pushed/late"),
    ).toMatchObject({ commit: "a".repeat(40), movedFiles: ["src/late.ts"] });
  });

  it("still refuses it-pushed/gap's part 3 of report ccc… sent again after its part 2 never came, when the pod stopped before the report was withdrawn", async () => {
    const ledger = coverageLedger(pool, "it-pushed/gap", "c".repeat(40));

    await ledger.begin();
    await ledger.partInOrder(1);

    expect(await ledger.partInOrder(3)).toBe(false);
    expect(await ledger.partInOrder(3)).toBe(false);
  });

  it("withdraws it-pushed/stale's commit aaa…, published while report ccc… began, when ccc…'s part 1 is sent again after its begin failed before its last clear", async () => {
    const ledger = coverageLedger(pool, "it-pushed/stale", "c".repeat(40));

    await ledger.begin();
    await pool.query(
      "INSERT INTO pipeline.ingest_state (repo, kind, commit_sha) VALUES ('it-pushed/stale', 'utopia-coverage', $1)",
      ["a".repeat(40)],
    );
    await ledger.begin();

    const { rows } = await pool.query(
      "SELECT kind, commit_sha FROM pipeline.ingest_state WHERE repo = 'it-pushed/stale' AND kind IN ('utopia-coverage', 'utopia-coverage-pending')",
    );

    expect(rows).toEqual([
      { kind: "utopia-coverage-pending", commit_sha: "c".repeat(40) },
    ]);
  });

  it("keeps it-pushed/own's commit ccc…, which a worker published while ccc…'s part 1 was sent again", async () => {
    const ledger = coverageLedger(pool, "it-pushed/own", "c".repeat(40));

    await ledger.begin();
    await pool.query(
      "INSERT INTO pipeline.ingest_state (repo, kind, commit_sha) VALUES ('it-pushed/own', 'utopia-coverage', $1)",
      ["c".repeat(40)],
    );
    await ledger.begin();

    const { rows } = await pool.query(
      "SELECT commit_sha FROM pipeline.ingest_state WHERE repo = 'it-pushed/own' AND kind = 'utopia-coverage'",
    );

    expect(rows).toEqual([{ commit_sha: "c".repeat(40) }]);
  });

  it("keeps it-pushed/no-report's pending report ccc… when a part with no report is given up unsent", async () => {
    await coverageLedger(pool, "it-pushed/no-report", "c".repeat(40)).begin();

    await withdrawOwedPart(pool, {
      repo: "it-pushed/no-report",
      delta: { commit: "c".repeat(40), deleted: ["src/gone.test.ts"] },
    });
    const { rows } = await pool.query(
      "SELECT commit_sha FROM pipeline.ingest_state WHERE repo = 'it-pushed/no-report' AND kind = 'utopia-coverage-pending'",
    );

    expect(rows).toEqual([{ commit_sha: "c".repeat(40) }]);
  });

  it("keeps it-pushed/given-up-upload's report ccc… of upload run-b pending and as the report that began when a part of the overtaken upload run-a is given up unsent", async () => {
    const C3 = "c".repeat(40);

    await pool.query(
      `INSERT INTO pipeline.ingest_state (repo, kind, commit_sha) VALUES
        ('it-pushed/given-up-upload', 'utopia-coverage-began', $1),
        ('it-pushed/given-up-upload', 'utopia-coverage-began-report', $1 || '~run-b'),
        ('it-pushed/given-up-upload', 'utopia-coverage-pending', $1 || '~run-b'),
        ('it-pushed/given-up-upload', 'utopia-coverage-part', $1 || '~run-b@1')`,
      [C3],
    );

    await withdrawOwedPart(pool, {
      repo: "it-pushed/given-up-upload",
      delta: { commit: C3, report: { commit: C3 }, upload: "run-a" },
    });
    const { rows } = await pool.query(
      "SELECT kind, commit_sha FROM pipeline.ingest_state WHERE repo = 'it-pushed/given-up-upload' ORDER BY kind",
    );

    expect(rows).toEqual([
      { kind: "utopia-coverage-began", commit_sha: C3 },
      { kind: "utopia-coverage-began-report", commit_sha: `${C3}~run-b` },
      { kind: "utopia-coverage-part", commit_sha: `${C3}~run-b@1` },
      { kind: "utopia-coverage-pending", commit_sha: `${C3}~run-b` },
    ]);
  });

  it("keeps it-pushed/uploads' report ccc… of upload run-b pending, and publishes nothing, when the sealed report ccc… of upload run-a is finished after run-b began under its upload", async () => {
    const C3 = "c".repeat(40);

    await pool.query(
      `INSERT INTO pipeline.ingest_state (repo, kind, commit_sha) VALUES
        ('it-pushed/uploads', 'utopia-coverage-sealed', $1 || '~run-a'),
        ('it-pushed/uploads', 'utopia-coverage-began', $1),
        ('it-pushed/uploads', 'utopia-coverage-began-report', $1 || '~run-b'),
        ('it-pushed/uploads', 'utopia-coverage-pending', $1 || '~run-b'),
        ('it-pushed/uploads', 'utopia-coverage-covered', $1 || '~run-b')`,
      [C3],
    );
    const sealed = (await sealedReports(pool)).filter(
      ({ repo }) => repo === "it-pushed/uploads",
    );

    await coverageLedger(pool, "it-pushed/uploads", sealed[0]!.commit, {
      upload: sealed[0]!.upload,
    }).finish();
    const { rows } = await pool.query(
      "SELECT kind, commit_sha FROM pipeline.ingest_state WHERE repo = 'it-pushed/uploads' AND kind IN ('utopia-coverage', 'utopia-coverage-pending') ORDER BY kind",
    );

    expect({ sealed, rows }).toEqual({
      sealed: [{ repo: "it-pushed/uploads", commit: C3, upload: "run-a" }],
      rows: [{ kind: "utopia-coverage-pending", commit_sha: `${C3}~run-b` }],
    });
  });

  it("lets it-pushed/order's part 2 of upload run-a, pending under its upload, be pushed after its part 1, and refuses it before its push once upload run-b of the same commit ccc… began under its upload", async () => {
    const C3 = "c".repeat(40);

    await pool.query(
      `INSERT INTO pipeline.ingest_state (repo, kind, commit_sha) VALUES
        ('it-pushed/order', 'utopia-coverage-began', $1),
        ('it-pushed/order', 'utopia-coverage-began-report', $1 || '~run-a'),
        ('it-pushed/order', 'utopia-coverage-pending', $1 || '~run-a'),
        ('it-pushed/order', 'utopia-coverage-part', $1 || '~run-a@1')`,
      [C3],
    );
    const runA = coverageLedger(pool, "it-pushed/order", C3, {
      upload: "run-a",
    });
    const before = await runA.mayPush(2);

    await pool.query(
      "UPDATE pipeline.ingest_state SET commit_sha = $1 WHERE repo = 'it-pushed/order' AND kind IN ('utopia-coverage-began-report', 'utopia-coverage-pending')",
      [`${C3}~run-b`],
    );

    expect({
      before,
      after: await runA.mayPush(2),
      overtaken: await runA.overtaken(),
    }).toEqual({ before: true, after: false, overtaken: true });
  });

  it("begins it-pushed/plain's report ccc… of upload run-a under its commit and upload, records its parts so, and publishes ccc… after its last part", async () => {
    const C3 = "c".repeat(40);
    const ledger = coverageLedger(pool, "it-pushed/plain", C3, {
      upload: "run-a",
    });

    await ledger.begin();
    await ledger.partInOrder(1);
    await ledger.covered();
    const { rows } = await pool.query(
      "SELECT kind, commit_sha FROM pipeline.ingest_state WHERE repo = 'it-pushed/plain' AND kind IN ('utopia-coverage-pending', 'utopia-coverage-part') ORDER BY kind",
    );
    const mayPush = await ledger.mayPush(2);

    await ledger.partInOrder(2);
    await ledger.finish();

    expect({
      rows,
      mayPush,
      published: (
        await new PgMirroredDocRecords(pool).coverageBaseline("it-pushed/plain")
      )?.commit,
    }).toEqual({
      rows: [
        { kind: "utopia-coverage-part", commit_sha: `${C3}~run-a@1` },
        { kind: "utopia-coverage-pending", commit_sha: `${C3}~run-a` },
      ],
      mayPush: true,
      published: C3,
    });
  });

  it("refuses it-pushed/skip's part 3 of report ccc… before its push when its part 2 was never pushed, and lets any part 1 be pushed", async () => {
    const ledger = coverageLedger(pool, "it-pushed/skip", "c".repeat(40), {
      upload: "run-a",
    });

    await ledger.begin();
    await ledger.partInOrder(1);

    expect({
      part3: await ledger.mayPush(3),
      part1: await ledger.mayPush(1),
    }).toEqual({ part3: false, part1: true });
  });

  it("takes it-pushed/legacy's report ccc… as not overtaken when a lore-api that records no report began it, and as overtaken by report ddd…", async () => {
    const C3 = "c".repeat(40);
    const ledger = coverageLedger(pool, "it-pushed/legacy", C3, {
      upload: "run-a",
    });

    await ledger.begin();
    await pool.query(
      "UPDATE pipeline.ingest_state SET commit_sha = $1 WHERE repo = 'it-pushed/legacy' AND kind = 'utopia-coverage-began-report'",
      [`${"e".repeat(40)}~old`],
    );
    const stale = await ledger.overtaken();

    await pool.query(
      "UPDATE pipeline.ingest_state SET commit_sha = $1 WHERE repo = 'it-pushed/legacy' AND kind = 'utopia-coverage-began'",
      ["d".repeat(40)],
    );

    expect({ stale, newer: await ledger.overtaken() }).toEqual({
      stale: false,
      newer: true,
    });
  });

  it("goes on with it-pushed/adopt's report ccc… of upload run-a that a lore-api before the upload began and recorded by its commit alone, and publishes ccc… after its last part", async () => {
    const C3 = "c".repeat(40);

    await pool.query(
      `INSERT INTO pipeline.ingest_state (repo, kind, commit_sha) VALUES
        ('it-pushed/adopt', 'utopia-coverage-began', $1),
        ('it-pushed/adopt', 'utopia-coverage-pending', $1),
        ('it-pushed/adopt', 'utopia-coverage-covered', $1),
        ('it-pushed/adopt', 'utopia-coverage-part', $1 || '@1')`,
      [C3],
    );
    const ledger = coverageLedger(pool, "it-pushed/adopt", C3, {
      upload: "run-a",
    });
    const mayPush = await ledger.mayPush(2);

    await ledger.partInOrder(2);
    await ledger.finish();

    expect({
      mayPush,
      published: (
        await new PgMirroredDocRecords(pool).coverageBaseline("it-pushed/adopt")
      )?.commit,
    }).toEqual({ mayPush: true, published: C3 });
  });

  it("finishes it-pushed/exact's sealed report ccc… of upload run-a only under that name, and leaves report ccc… a runner without upload began pending", async () => {
    const C3 = "c".repeat(40);

    await pool.query(
      `INSERT INTO pipeline.ingest_state (repo, kind, commit_sha) VALUES
        ('it-pushed/exact', 'utopia-coverage-sealed', $1 || '~run-a'),
        ('it-pushed/exact', 'utopia-coverage-began', $1),
        ('it-pushed/exact', 'utopia-coverage-began-report', $1),
        ('it-pushed/exact', 'utopia-coverage-pending', $1),
        ('it-pushed/exact', 'utopia-coverage-covered', $1)`,
      [C3],
    );

    await coverageLedger(pool, "it-pushed/exact", C3, {
      upload: "run-a",
      exact: true,
    }).finish();
    const { rows } = await pool.query(
      "SELECT kind, commit_sha FROM pipeline.ingest_state WHERE repo = 'it-pushed/exact' AND kind IN ('utopia-coverage', 'utopia-coverage-pending') ORDER BY kind",
    );

    expect(rows).toEqual([{ kind: "utopia-coverage-pending", commit_sha: C3 }]);
  });

  it("begins it-pushed/by-upload's report ccc… of upload run-a under its commit and upload, and names the time it began by the commit alone", async () => {
    const C3 = "c".repeat(40);
    const ledger = coverageLedger(pool, "it-pushed/by-upload", C3, {
      upload: "run-a",
    });

    await ledger.begin();
    await ledger.partInOrder(1);
    const { rows } = await pool.query(
      "SELECT kind, commit_sha FROM pipeline.ingest_state WHERE repo = 'it-pushed/by-upload' ORDER BY kind",
    );

    expect(rows).toEqual([
      { kind: "utopia-coverage-began", commit_sha: C3 },
      { kind: "utopia-coverage-began-report", commit_sha: `${C3}~run-a` },
      { kind: "utopia-coverage-part", commit_sha: `${C3}~run-a@1` },
      { kind: "utopia-coverage-pending", commit_sha: `${C3}~run-a` },
    ]);
  });

  it("drops it-pushed/resealed's sealed report ccc… of upload run-a once run-b of the same commit begins, so run-a publishes nothing", async () => {
    const C3 = "c".repeat(40);

    await pool.query(
      `INSERT INTO pipeline.ingest_state (repo, kind, commit_sha) VALUES
        ('it-pushed/resealed', 'utopia-coverage-sealed', $1 || '~run-a'),
        ('it-pushed/resealed', 'utopia-coverage-began', $1),
        ('it-pushed/resealed', 'utopia-coverage-began-report', $1 || '~run-a'),
        ('it-pushed/resealed', 'utopia-coverage-pending', $1 || '~run-a'),
        ('it-pushed/resealed', 'utopia-coverage-covered', $1 || '~run-a')`,
      [C3],
    );

    await coverageLedger(pool, "it-pushed/resealed", C3, {
      upload: "run-b",
    }).begin();
    await coverageLedger(pool, "it-pushed/resealed", C3, {
      upload: "run-a",
      exact: true,
    }).finish();
    const { rows } = await pool.query(
      "SELECT kind, commit_sha FROM pipeline.ingest_state WHERE repo = 'it-pushed/resealed' AND kind <> 'utopia-coverage-began' ORDER BY kind",
    );

    expect(rows).toEqual([
      { kind: "utopia-coverage-began-report", commit_sha: `${C3}~run-b` },
      { kind: "utopia-coverage-pending", commit_sha: `${C3}~run-b` },
    ]);
  });

  it("withdraws only commit ddd…, which the newer report ddd… of it-pushed/newer published, when a part of the older report ccc… fails, and keeps ddd… as the report that began and pending", async () => {
    const C3 = "c".repeat(40);
    const D3 = "d".repeat(40);
    const older = coverageLedger(pool, "it-pushed/newer", C3);

    await older.begin();
    await coverageLedger(pool, "it-pushed/newer", D3).begin();
    await pool.query(
      "INSERT INTO pipeline.ingest_state (repo, kind, commit_sha) VALUES ('it-pushed/newer', 'utopia-coverage', $1)",
      [D3],
    );
    await older.forget();
    const { rows } = await pool.query(
      "SELECT kind, commit_sha FROM pipeline.ingest_state WHERE repo = 'it-pushed/newer' ORDER BY kind",
    );

    expect(rows).toEqual([
      { kind: "utopia-coverage-began", commit_sha: D3 },
      { kind: "utopia-coverage-began-report", commit_sha: D3 },
      { kind: "utopia-coverage-pending", commit_sha: D3 },
    ]);
  });
});
