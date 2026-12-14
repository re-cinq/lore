// The test files a repository's switch-over waits for after a state changed: every file a report has to write again. The ledger alone cannot name them: a file whose links are all edges and which has none to write holds nothing, as a deleted file does. So each change adds the files the ledger holds then to a list of the switch-over's own, under `/edge-switch-files`, a key no repository path takes, and a file stays on it until the default branch no longer has it.

import type { Pool } from "pg";

type Queryable = Pick<Pool, "query">;

const FILES_KEY = "/edge-switch-files";

/** A test file's row: the last write of it, which a write records only once its items landed, also when the file has none left; the set rows do not count, as they are written after a failed item push too. A write invalidates the file's indexed coverage before its first request, and a write that landed records the index again or, without the index, drops it, so a row that differs from its index was touched by a write that has not landed: `invalidated`. */
const FILE_COLUMNS = `substr(p.path, 6) AS path,
    p.updated_at AS written_at,
    EXISTS (SELECT 1 FROM lore.utopia_coverage_by_file c
      WHERE c.repo = lower(p.repo) AND c.test_key = p.path AND c.source_path = ''
        AND c.recorded_at <> p.updated_at) AS invalidated`;

const HOLDS_SETS = `EXISTS (
      SELECT 1 FROM lore.utopia_pushed_items e
      WHERE lower(e.repo) = lower(p.repo)
        AND e.path IN ('/edge-sets:' || p.path, '/edge-sets-open:' || p.path)
        AND cardinality(e.external_ids) > 0)`;

/** The test files the ledger holds, as `heldPaths` reads them: items of the file alone, or set keys landed or open. */
const HELD_SQL = `SELECT ${FILE_COLUMNS}
  FROM lore.utopia_pushed_items p
  WHERE lower(p.repo) = lower($1) AND starts_with(p.path, 'test:') AND p.kind IS NULL
    AND (cardinality(p.external_ids) > 0 OR ${HOLDS_SETS})
    AND NOT EXISTS (SELECT 1 FROM unnest(p.external_ids) AS held(id)
      WHERE NOT starts_with(held.id, p.path))`;

const LISTED_FROM = `FROM lore.utopia_pushed_items l
  CROSS JOIN LATERAL unnest(l.external_ids) AS listed(key)
  JOIN lore.utopia_pushed_items p
    ON lower(p.repo) = lower(l.repo) AND p.path = listed.key
  WHERE lower(l.repo) = lower($1) AND l.path = '${FILES_KEY}'`;

/** The rows of the files on the switch-over's list, whatever they hold now. */
const LISTED_SQL = `SELECT ${FILE_COLUMNS} ${LISTED_FROM}`;

const BEHIND_SQL = `WITH files AS (${HELD_SQL} UNION ${LISTED_SQL})
  SELECT path, count(*) OVER ()::int AS behind FROM files
  WHERE written_at <= $2::timestamptz OR invalidated
  ORDER BY path COLLATE "C" LIMIT 3`;

/** The test files the ledger holds or the switch-over lists whose last write is not after `since`, or has not landed: how many, and the first few by path. */
export async function testFilesBehind(
  db: Queryable,
  repo: string,
  since: string,
): Promise<{ count: number; sample: string[] }> {
  const { rows } = await db.query<{ path: string; behind: number }>(
    BEHIND_SQL,
    [repo, since],
  );

  return {
    count: rows.at(0)?.behind ?? 0,
    sample: rows.map((row) => row.path),
  };
}

const LIST_SQL = `INSERT INTO lore.utopia_pushed_items (repo, path, external_ids)
  SELECT $1, '${FILES_KEY}', coalesce(array_agg(key ORDER BY key COLLATE "C"), '{}')
  FROM (
    SELECT 'test:' || held.path AS key FROM (${HELD_SQL}) AS held
    UNION
    SELECT unnest(external_ids) FROM lore.utopia_pushed_items
    WHERE lower(repo) = lower($1) AND path = '${FILES_KEY}'
  ) AS keys
  ON CONFLICT ((lower(repo)), path) DO UPDATE
    SET external_ids = EXCLUDED.external_ids, updated_at = now()`;

/** Adds the test files the ledger holds now to the switch-over's list; run in the transaction of a state change, under the edge-state lock, so no file write runs beside it. */
export async function listHeldTestFiles(
  db: Queryable,
  repo: string,
): Promise<void> {
  await db.query(LIST_SQL, [repo]);
}

const BARE_SQL = `SELECT substr(p.path, 6) AS path ${LISTED_FROM}
    AND cardinality(p.external_ids) = 0 AND NOT ${HOLDS_SETS}
  ORDER BY p.path COLLATE "C"`;

/** The listed test files the ledger holds nothing for now: each has no link to write, or is deleted. */
export async function bareListedTestFiles(
  db: Queryable,
  repo: string,
): Promise<string[]> {
  const { rows } = await db.query<{ path: string }>(BARE_SQL, [repo]);

  return rows.map((row) => row.path);
}

const UNLIST_SQL = `UPDATE lore.utopia_pushed_items
  SET external_ids = ARRAY(SELECT key FROM unnest(external_ids) AS kept(key)
        WHERE key <> ALL (SELECT 'test:' || gone FROM unnest($2::text[]) AS left_out(gone))),
      updated_at = now()
  WHERE lower(repo) = lower($1) AND path = '${FILES_KEY}'`;

/** Takes test files off the switch-over's list: the default branch no longer has them, so no report writes them again. */
export async function unlistTestFiles(
  db: Queryable,
  repo: string,
  paths: readonly string[],
): Promise<void> {
  await db.query(UNLIST_SQL, [repo, paths]);
}
