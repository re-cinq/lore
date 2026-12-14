import type { Pool } from "pg";
import type { StatementItem } from "@re-cinq/lore-shared/utopia/statements.js";
import { coverageRangesByFile } from "@re-cinq/lore-shared/utopia/mirror-test-report.js";
import { savePushedItems } from "./pushed-items.js";

const INVALIDATE_SQL = `UPDATE lore.utopia_pushed_items p
  SET updated_at = clock_timestamp()
  WHERE lower(p.repo) = lower($1) AND p.path = $2 AND EXISTS (
    SELECT 1 FROM lore.utopia_coverage_by_file c
    WHERE c.repo = lower($1) AND c.test_key = $2 AND c.source_path = ''
      AND c.recorded_at = p.updated_at)`;

/** Before Utopia starts accepting replacements, stop serving the old projection. */
export async function invalidateCoverage(
  pool: Pick<Pool, "query">,
  repo: string,
  key: string,
): Promise<void> {
  try {
    await pool.query(INVALIDATE_SQL, [repo, key]);
  } catch (error) {
    if (!indexMigrationPending(error)) {
      throw error;
    }
  }
}

const RECORD_SQL = `WITH coverage AS (
    SELECT key AS source_path, value AS ranges FROM jsonb_each($4::jsonb)
    UNION ALL SELECT '', '[]'::jsonb
  ), recorded AS (
    INSERT INTO lore.utopia_pushed_items (repo, path, external_ids, updated_at)
    VALUES ($1, $2, $3, clock_timestamp())
    ON CONFLICT ((lower(repo)), path) DO UPDATE
      SET external_ids = EXCLUDED.external_ids, updated_at = clock_timestamp()
    RETURNING updated_at
  ), removed AS (
    DELETE FROM lore.utopia_coverage_by_file c
    WHERE c.repo = lower($1) AND c.test_key = $2
      AND NOT EXISTS (SELECT 1 FROM coverage WHERE source_path = c.source_path)
  )
  INSERT INTO lore.utopia_coverage_by_file (repo, test_key, source_path, ranges, recorded_at)
  SELECT lower($1), $2, source_path, ranges, updated_at FROM coverage CROSS JOIN recorded
  ON CONFLICT (repo, test_key, source_path) DO UPDATE
    SET ranges = EXCLUDED.ranges, recorded_at = EXCLUDED.recorded_at`;

/** The ledger row written with the ids given as `ids` in SQL, and no projection left beside it. */
const withoutProjection = (ids: string) => `WITH removed AS (
    DELETE FROM lore.utopia_coverage_by_file WHERE repo = lower($1) AND test_key = $2
  )
  INSERT INTO lore.utopia_pushed_items (repo, path, external_ids, updated_at)
  VALUES ($1, $2, ${ids}, clock_timestamp())
  ON CONFLICT ((lower(repo)), path) DO UPDATE
    SET external_ids = EXCLUDED.external_ids, updated_at = clock_timestamp()`;

const UNINDEXED_SQL = withoutProjection("$3");
const CLEAR_SQL = withoutProjection("'{}'");

/** Publishes a complete projection and the exact mirror ledger revision together. A file written without a projection, as every file is while the index is off, drops the one an earlier write published: it would differ from the ledger for good, as the projection of a write that has not landed does. */
export async function recordIndexedCoverage(
  pool: Pick<Pool, "query">,
  repo: string,
  key: string,
  statements: readonly StatementItem[],
): Promise<void> {
  const ids = statements.map(({ externalId }) => externalId);
  const ranges = encodedCoverage(repo, key, statements);
  const recorded =
    ranges === null
      ? pool.query(UNINDEXED_SQL, [repo, key, ids])
      : pool.query(RECORD_SQL, [repo, key, ids, ranges]);

  return tolerateMissingIndex(recorded, () =>
    savePushedItems(pool, repo, key, ids),
  );
}

function encodedCoverage(
  repo: string,
  key: string,
  statements: readonly StatementItem[],
): string | null {
  if (process.env.LORE_UTOPIA_COVERAGE_INDEX !== "true") {
    return null;
  }
  const coverage = coverageRangesByFile(statements);

  return indexablePaths(repo, key, coverage.keys())
    ? JSON.stringify(Object.fromEntries(coverage))
    : null;
}

// Leave room for index tuple metadata even with incompressible UTF-8 paths.
function indexablePaths(
  repo: string,
  key: string,
  paths: Iterable<string>,
): boolean {
  const size = Buffer.byteLength(repo.toLowerCase()) + Buffer.byteLength(key);

  return (
    size < 2400 &&
    [...paths].every((path) => size + Buffer.byteLength(path) < 2400)
  );
}

/** A removed test file has no live projection and an empty ledger. */
export async function clearIndexedCoverage(
  pool: Pick<Pool, "query">,
  repo: string,
  key: string,
): Promise<void> {
  return tolerateMissingIndex(pool.query(CLEAR_SQL, [repo, key]), () =>
    savePushedItems(pool, repo, key, []),
  );
}

async function tolerateMissingIndex(
  query: Promise<unknown>,
  fallback: () => Promise<void>,
): Promise<void> {
  try {
    await query;
  } catch (error) {
    if (!indexMigrationPending(error)) {
      throw error;
    }
    await fallback();
  }
}

function indexMigrationPending(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "42P01"
  );
}
