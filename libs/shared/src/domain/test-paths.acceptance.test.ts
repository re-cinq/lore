import { describe, it, expect } from "vitest";
import { Pool } from "pg";
import { isTestFile, TEST_PATH_SQL_PATTERN } from "./test-paths.js";
import { probeTestDatabase, testDatabase } from "../lib/test-database.js";

const TEST_DB = testDatabase();
const PG_CONFIG = { ...TEST_DB.config, connectionTimeoutMillis: 1000 };

async function pgReachable(): Promise<{ ok: boolean; why: string }> {
  const probe = new Pool(PG_CONFIG);

  try {
    await probe.query("SELECT 1");

    return { ok: true, why: "" };
  } catch (err) {
    return { ok: false, why: `unreachable: ${(err as Error).message}` };
  } finally {
    await probe.end();
  }
}

const pg = await probeTestDatabase(TEST_DB, pgReachable);

describe("the Postgres test-path pattern is actually exercised", () => {
  it(pg.ok ? "runs against Postgres" : `SKIPPED — ${pg.why}`, () => {
    expect(pg.ok || process.env.LORE_REQUIRE_PG_CONTRACT !== "1").toBe(true);
  });
});

describe.skipIf(!pg.ok)("in Postgres", () => {
  const testPaths = [
    "mcp-server/src/local-runner.test.ts",
    "web-ui/src/lib/spec-summary.test.tsx",
    "agent/src/jobs/spec-test-linker.spec.ts",
    "src/__tests__/router.ts",
    "pkg/store/store_test.go",
    "api/tests/test_user.py",
    "api/user_test.py",
    "src/main/CalculatorTest.java",
    "src/test/CalculatorTests.kt",
    "src/store/store_test.rs",
    "spec/models/user_spec.rb",
    "Tests/CalculatorTests.cs",
    "tests/CalculatorTest.php",
  ];
  const productionPaths = [
    "shared/src/test-paths.ts",
    "mcp-server/src/routes.ts",
    "specs/local-task-runner/spec.md",
    "src/tested/handler.ts",
    "pkg/store/store.go",
    "app/foo.py",
    "src/Production.java",
    "src/foo.rs",
    "lib/foo.rb",
    "src/Service.cs",
    "src/Controller.php",
  ];

  it("matches the same 13 test paths and 11 production paths in Postgres through TEST_PATH_SQL_PATTERN", async () => {
    const pool = new Pool(PG_CONFIG);

    try {
      const { rows } = await pool.query<{ matches: boolean }>(
        "SELECT path ~ $2 AS matches FROM unnest($1::text[]) AS path",
        [[...testPaths, ...productionPaths], TEST_PATH_SQL_PATTERN],
      );

      expect(rows.map((row) => row.matches)).toEqual([
        ...testPaths.map(isTestFile),
        ...productionPaths.map(isTestFile),
      ]);
    } finally {
      await pool.end();
    }
  });
});
