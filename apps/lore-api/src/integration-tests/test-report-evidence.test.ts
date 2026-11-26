import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import pg from "pg";
import { PgTestReports } from "@re-cinq/lore-shared/project/test-reports/test-reports-pg.js";

const migration = (name: string) =>
  readFileSync(
    new URL(
      `../../../../deploy/chart/charts/ui-helm/migrations/${name}`,
      import.meta.url,
    ),
    "utf-8",
  );

const CLEAR =
  "DELETE FROM pipeline.test_reports WHERE repo ILIKE 'it-evidence/%'";

describe("PgTestReports newestEvidence", () => {
  let pool: pg.Pool;
  let reports: PgTestReports;

  const push = (
    repo: string,
    commit: string,
    file: string,
    outcome: "passed" | "failed" = "passed",
  ) => {
    const id = `${file}::${commit}`;

    return reports.upsertLatest({
      repo,
      commit,
      branch: "main",
      tests: [{ id, name: "runs", file }],
      outcomes: { [id]: outcome === "passed" },
    });
  };

  beforeAll(async () => {
    pool = new pg.Pool({
      host: process.env.LORE_DB_HOST || "localhost",
      port: parseInt(process.env.LORE_DB_PORT || "5432"),
      database: process.env.LORE_DB_NAME || "lore",
      user: process.env.LORE_DB_USER || "lore",
      password: process.env.LORE_DB_PASSWORD || "test",
    });
    await pool.query(migration("0069_test_reports.sql"));
    await pool.query(migration("0148_test_reports_repo_case_idx.sql"));
    await pool.query(CLEAR);
    reports = new PgTestReports(pool);
  });

  afterAll(async () => {
    await pool?.query(CLEAR);
    await pool?.end();
  });

  it("keeps src/old.test.ts's failed result from 60 reports before main's newest, read for it-evidence/myrepo though CI posted it-evidence/MyRepo", async () => {
    await push("it-evidence/MyRepo", "old", "src/old.test.ts", "failed");

    for (let n = 0; n < 60; n++) {
      await push("it-evidence/MyRepo", `c${n}`, "src/a.test.ts");
    }

    const newest = await reports.newestEvidence("it-evidence/myrepo", "main", [
      "src/old.test.ts",
    ]);

    expect(newest?.outcomes).toEqual({
      "src/a.test.ts::c59": true,
      "src/old.test.ts::old": false,
    });
  });

  it("carries only src/a.test.ts's failed result from the old report that also ran src/b.test.ts, so b keeps no result from it", async () => {
    await reports.upsertLatest({
      repo: "it-evidence/two",
      commit: "old",
      branch: "main",
      tests: [
        { id: "a::old", name: "runs", file: "src/a.test.ts" },
        { id: "b::old", name: "runs", file: "src/b.test.ts" },
      ],
      outcomes: { "a::old": false, "b::old": true },
    });

    for (let n = 0; n < 60; n++) {
      await push("it-evidence/two", `c${n}`, "src/c.test.ts");
    }

    const newest = await reports.newestEvidence("it-evidence/two", "main", [
      "src/a.test.ts",
    ]);

    expect(newest?.outcomes).toEqual({
      "src/c.test.ts::c59": true,
      "a::old": false,
    });
  });

  it("names 0a0a0a0 as the commit src/old.test.ts's anchors were counted at, the report 60 pushes back that ran it", async () => {
    await reports.upsertLatest({
      repo: "it-evidence/anchored",
      commit: "0a0a0a0",
      branch: "main",
      tests: [{ id: "old::t", name: "runs", file: "src/old.test.ts" }],
      outcomes: { "old::t": false },
    });

    for (let n = 0; n < 60; n++) {
      await push("it-evidence/anchored", `c${n}`, "src/a.test.ts");
    }

    const newest = await reports.newestEvidence(
      "it-evidence/anchored",
      "main",
      ["src/old.test.ts"],
    );

    expect(newest?.anchoredAt).toEqual({ "src/old.test.ts": "0a0a0a0" });
  });

  it("reads no report for trunk, which CI never reported, and o2 as the newest of IT-EVIDENCE/OTHER on main", async () => {
    await push("it-evidence/other", "o1", "src/b.test.ts", "failed");
    await push("it-evidence/other", "o2", "src/c.test.ts");

    expect([
      await reports.newestEvidence("it-evidence/other", "trunk", []),
      (await reports.newestEvidence("IT-EVIDENCE/OTHER", "main", []))?.commit,
    ]).toEqual([null, "o2"]);
  });
});
