import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { Pool } from "pg";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  probeTestDatabase,
  testDatabase,
} from "@re-cinq/lore-shared/lib/test-database.js";

const MIGRATIONS_DIR = resolve(
  import.meta.dirname,
  "../../../../../..",
  "deploy/chart/charts/ui-helm/migrations",
);
const INGEST_TOKEN_KEY = "ingest_token";
const KEEP_KEY = "t025_keep_setting";
const FIXED_TIME = "2026-01-01T00:00:00.000Z";

const TEST_DB = testDatabase();
const PG_CONFIG = TEST_DB.config;

async function pgAvailable(): Promise<{ ok: boolean; why: string }> {
  const probe = new Pool({ ...PG_CONFIG, connectionTimeoutMillis: 1000 });

  try {
    const { rows } = await probe.query<{ present: boolean }>(
      "SELECT to_regclass('lore.settings') IS NOT NULL AS present",
    );

    return rows[0]?.present
      ? { ok: true, why: "" }
      : { ok: false, why: "lore.settings is absent, schema not applied" };
  } catch (err) {
    return { ok: false, why: `unreachable: ${(err as Error).message}` };
  } finally {
    await probe.end();
  }
}

const pgProbe = await probeTestDatabase(TEST_DB, pgAvailable);
const pgReady = pgProbe.ok;
const pool = new Pool(PG_CONFIG);

afterAll(async () => {
  if (pgReady) {
    await pool.query("DELETE FROM lore.settings WHERE key = ANY($1)", [
      [INGEST_TOKEN_KEY, KEEP_KEY],
    ]);
  }
  await pool.end();
});

describe("delete stored ingest_token setting migration (FR-404)", () => {
  it("adds one migration after 0152 whose only statement deletes key = 'ingest_token' from lore.settings", () => {
    const analyses = findIngestTokenMigrations().map((migration) =>
      analyzeMigrationSql(migration.sql),
    );

    expect(analyses).toEqual([
      {
        statementCount: 1,
        deletesOnlyIngestTokenFromSettings: true,
        hasDropOrTruncate: false,
      },
    ]);
  });
});

describe("delete ingest_token migration runs against Postgres", () => {
  it(
    pgReady ? "runs against a migrated Postgres" : `SKIPPED, ${pgProbe.why}`,
    () => {
      expect(pgReady || process.env.LORE_REQUIRE_PG_CONTRACT !== "1").toBe(
        true,
      );
    },
  );
});

describe.skipIf(!pgReady)(
  "delete stored ingest_token setting migration against Postgres (FR-404)",
  () => {
    afterEach(async () => {
      await pool.query("DELETE FROM lore.settings WHERE key = ANY($1)", [
        [INGEST_TOKEN_KEY, KEEP_KEY],
      ]);
    });

    it("deletes ingest_token while leaving other settings unchanged, and succeeds unchanged on a second run", async () => {
      const migrations = findIngestTokenMigrations();

      enforceTrue(
        migrations.length === 1,
        Error,
        `expected one migration (> 0152) for ingest_token, found ${migrations.length}`,
      );

      await seedTestSettings();

      const sql = migrations[0].sql;

      await pool.query(sql);

      const afterFirst = await readTestSettings();

      await pool.query(sql);

      const afterSecond = await readTestSettings();

      expect({ afterFirst, afterSecond }).toEqual({
        afterFirst: [
          {
            key: KEEP_KEY,
            value: "keep-me",
            updatedAt: FIXED_TIME,
          },
        ],
        afterSecond: [
          {
            key: KEEP_KEY,
            value: "keep-me",
            updatedAt: FIXED_TIME,
          },
        ],
      });
    });
  },
);

function findIngestTokenMigrations() {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => {
      const match = /^(\d+)_.+\.sql$/.exec(name);

      return match !== null && Number(match[1]) > 152;
    })
    .sort()
    .map((name) => ({
      name,
      sql: readFileSync(join(MIGRATIONS_DIR, name), "utf-8"),
    }))
    .filter(
      ({ name, sql }) =>
        /ingest_token/i.test(name) || /ingest_token/i.test(sql),
    );
}

function analyzeMigrationSql(sql: string) {
  const stripped = stripSqlComments(sql);
  const statements = stripped
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const normalized = (statements[0] ?? "").replace(/\s+/g, " ");

  return {
    statementCount: statements.length,
    deletesOnlyIngestTokenFromSettings:
      statements.length === 1 &&
      /^delete\s+from\s+lore\.settings\s+where\s+key\s*=\s*'ingest_token'$/i.test(
        normalized,
      ),
    hasDropOrTruncate: /\b(drop|truncate)\b/i.test(stripped),
  };
}

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--.*/g, " ");
}

async function seedTestSettings(): Promise<void> {
  await pool.query(
    `INSERT INTO lore.settings (key, value, updated_at)
     VALUES ($1, $2, $5::timestamptz), ($3, $4, $5::timestamptz)
     ON CONFLICT (key) DO UPDATE
       SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
    [INGEST_TOKEN_KEY, "legacy-shared-secret", KEEP_KEY, "keep-me", FIXED_TIME],
  );
}

async function readTestSettings(): Promise<
  { key: string; value: string; updatedAt: string }[]
> {
  const { rows } = await pool.query<{
    key: string;
    value: string;
    updated_at: Date;
  }>(
    "SELECT key, value, updated_at FROM lore.settings WHERE key = ANY($1) ORDER BY key",
    [[INGEST_TOKEN_KEY, KEEP_KEY]],
  );

  return rows.map((row) => ({
    key: row.key,
    value: row.value,
    updatedAt: row.updated_at.toISOString(),
  }));
}
