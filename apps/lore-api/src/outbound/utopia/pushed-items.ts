// The statement items last pushed for each mirrored document (lore.utopia_pushed_items, migration 0123), so the ones a later version no longer has are tombstoned; and each document's kind and status (migration 0146), which the trace reads list documents by.

import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { DocListing } from "@re-cinq/lore-shared/utopia/mirror-document.js";
import type { MirroredDocKind } from "@re-cinq/lore-shared/utopia/doc-statements.js";
import { PENDING_TEST_TOMBSTONES } from "@re-cinq/lore-shared/utopia/mirror-test-report.js";

export async function pushedItemsFor(
  pool: Pick<Pool, "query">,
  repo: string,
  path: string,
): Promise<string[]> {
  const { rows } = await pool.query<{ external_ids: string[] }>(
    "SELECT external_ids FROM lore.utopia_pushed_items WHERE lower(repo) = lower($1) AND path = $2",
    [repo, path],
  );

  return rows.at(0)?.external_ids ?? [];
}

/** The item ids last pushed under each path, in the order asked, read in one statement so the rows come from one snapshot; none for a path with no row. */
export async function pushedItemsForPaths(
  pool: Pick<Pool, "query">,
  repo: string,
  paths: readonly string[],
): Promise<string[][]> {
  const { rows } = await pool.query<{ path: string; external_ids: string[] }>(
    "SELECT path, external_ids FROM lore.utopia_pushed_items WHERE lower(repo) = lower($1) AND path = ANY($2::text[])",
    [repo, paths],
  );
  const held = new Map(rows.map((row) => [row.path, row.external_ids]));

  return paths.map((path) => held.get(path) ?? []);
}

/** One row per document, matched on the repo without regard to case, so the latest push replaces the list. */
export async function savePushedItems(
  pool: Pick<Pool, "query">,
  repo: string,
  path: string,
  externalIds: string[],
): Promise<void> {
  await pool.query(
    `INSERT INTO lore.utopia_pushed_items (repo, path, external_ids) VALUES ($1, $2, $3)
     ON CONFLICT ((lower(repo)), path) DO UPDATE
       SET external_ids = EXCLUDED.external_ids, updated_at = now()`,
    [repo, path, externalIds],
  );
}

/** The document's kind and status pill, or none once it is deleted; a document not yet in the table gets a row with no items, which its first push fills. A failed write is logged and never fails the mirror: lore-api may roll out before the migration that adds the columns has run. */
export async function saveDocListing(
  pool: Pool,
  repo: string,
  path: string,
  listing: DocListing | null,
): Promise<void> {
  await pool
    .query(
      `INSERT INTO lore.utopia_pushed_items (repo, path, external_ids, kind, status)
     VALUES ($1, $2, '{}', $3, $4)
     ON CONFLICT ((lower(repo)), path) DO UPDATE
       SET kind = EXCLUDED.kind, status = EXCLUDED.status, updated_at = now()`,
      [repo, path, listing?.kind ?? null, listing?.status ?? null],
    )
    .catch((failure: unknown) => {
      console.warn(
        `[utopia] listing ${repo} ${path} was not saved: ${failure instanceof Error ? failure.message : String(failure)}`,
      );
    });
}

const MIRRORED_DOCS_SQL = `SELECT path FROM lore.utopia_pushed_items
  WHERE lower(repo) = lower($1) AND path NOT LIKE 'code:%' AND path NOT LIKE 'test:%'
    AND path <> 'sweep:docs' AND NOT starts_with(path, $2)
    AND NOT starts_with(path, '/')
    AND (kind IS NOT NULL OR cardinality(external_ids) > 0)
  ORDER BY path COLLATE "C"`;

/** The row that records a sweep of the repo's docs and test-coverage sources still owed after one failed: a key no document path takes, holding one generation while the sweep is owed and none once it landed. */
const OWED_SWEEP = "sweep:docs";

/** Records that the repo's sources owe a sweep, under a new generation, so a retry that started before it never forgets it; a failed write is logged, the failed sweep it follows being what fails the mirror. */
export async function oweSweep(pool: Pool, repo: string): Promise<void> {
  await recordOwedSweep(pool, repo).catch((failure: unknown) => {
    console.warn(
      `[utopia] the owed sweep of ${repo} was not recorded: ${failure instanceof Error ? failure.message : String(failure)}`,
    );
  });
}

/** Records that the repo's sources owe a sweep, under a new generation; a failed write throws. */
export async function recordOwedSweep(
  pool: Pick<Pool, "query">,
  repo: string,
): Promise<void> {
  await savePushedItems(pool, repo, OWED_SWEEP, [`owed:${randomUUID()}`]);
}

/** The generation of the sweep the repo owes, null when it owes none. */
export async function owedSweepGeneration(
  pool: Pool,
  repo: string,
): Promise<string | null> {
  return (await pushedItemsFor(pool, repo, OWED_SWEEP)).at(0) ?? null;
}

const OWING_SWEEP_SQL = `SELECT repo FROM lore.utopia_pushed_items
  WHERE path = $1 AND cardinality(external_ids) > 0 ORDER BY updated_at`;

/** Every repo whose sources owe a sweep. */
export async function reposOwingSweep(pool: Pool): Promise<string[]> {
  const { rows } = await pool.query<{ repo: string }>(OWING_SWEEP_SQL, [
    OWED_SWEEP,
  ]);

  return rows.map((row) => row.repo);
}

const FORGET_OWED_SWEEP_SQL = `UPDATE lore.utopia_pushed_items
  SET external_ids = '{}', updated_at = now()
  WHERE lower(repo) = lower($1) AND path = $2 AND external_ids = ARRAY[$3]::text[]`;

/** Forgets the owed sweep only while it is still the generation the sweep that landed was run for: one an ingest recorded meanwhile stays owed. */
export async function forgetOwedSweep(
  pool: Pool,
  repo: string,
  generation: string,
): Promise<void> {
  await pool.query(FORGET_OWED_SWEEP_SQL, [repo, OWED_SWEEP, generation]);
}

/** What a full ingest can find gone: a mirrored document of one kind, or a code or test file. */
export type HeldKind = MirroredDocKind | "code" | "test";

const HELD_DOCS_SQL = `SELECT path FROM lore.utopia_pushed_items
  WHERE lower(repo) = lower($1) AND kind = $2
  ORDER BY path COLLATE "C"`;

/** The file rows under a key prefix ($2) that hold ids, or, for a test file whose links are all edges, the keys of its edge sets that landed (`/edge-sets:<key>`) or are still to write or delete (`/edge-sets-open:<key>`, so a delete that failed is sent again by the next prune; specs/utopia-graph-mirror FR22.6); every id the row holds is the file's own (its path under the id prefix $3): a document whose path merely starts like a key carries a kind, or `stmt:` and `doc:` ids, and is no file. */
const HELD_FILES_SQL = `SELECT substr(p.path, length($2) + 1) AS path FROM lore.utopia_pushed_items p
  WHERE lower(p.repo) = lower($1) AND starts_with(p.path, $2) AND p.kind IS NULL
    AND (cardinality(p.external_ids) > 0 OR EXISTS (
      SELECT 1 FROM lore.utopia_pushed_items e
      WHERE lower(e.repo) = lower(p.repo)
        AND e.path IN ('/edge-sets:' || p.path, '/edge-sets-open:' || p.path)
        AND cardinality(e.external_ids) > 0))
    AND NOT EXISTS (SELECT 1 FROM unnest(p.external_ids) AS held(id)
      WHERE NOT starts_with(held.id, $3 || substr(p.path, length($2) + 1)))
  ORDER BY p.path COLLATE "C"`;

/** The repo paths Utopia holds of one kind, as Lore recorded them: a document listed with that kind, with statement items or none, and a `code:` or `test:` key still holding item ids of that file alone, so a file whose tombstones failed stays held and is tried again, while a document whose path starts like such a key is none; a deleted document (no kind), a tombstoned file (no ids left) and the owed sweep's `sweep:docs` key are none. A failed read throws, so a caller prunes nothing on it. */
export async function heldPaths(
  pool: Pool,
  repo: string,
  kind: HeldKind,
): Promise<string[]> {
  const { rows } =
    kind === "code" || kind === "test"
      ? await pool.query<{ path: string }>(HELD_FILES_SQL, [
          repo,
          `${kind}:`,
          `${kind}:`,
        ])
      : await pool.query<{ path: string }>(HELD_DOCS_SQL, [repo, kind]);

  return rows.map((row) => row.path);
}

/** The deleted test files whose tombstones are still owed: the ids whose tombstone failed wait under `/tombstone:test:<path>`, apart from the file's cleared `test:<path>` row, until a later run's tombstones land. A failed read throws. */
export async function pendingTestTombstonePaths(
  pool: Pool,
  repo: string,
): Promise<string[]> {
  const { rows } = await pool.query<{ path: string }>(HELD_FILES_SQL, [
    repo,
    PENDING_TEST_TOMBSTONES,
    "test:",
  ]);

  return rows.map((row) => row.path);
}

/** Every document Lore records as mirrored for the repo: listed with a kind, or still holding statement items, as a deleted one whose tombstones failed does; the `code:` and `test:` keys are no documents, nor are the owed sweep's `sweep:docs` key and a deleted test file's pending `/tombstone:test:<path>` key, which no repository path takes. A failed read is logged and answers none, so nothing is unmirrored on it. */
export async function mirroredDocPaths(
  pool: Pool,
  repo: string,
): Promise<string[]> {
  return pool
    .query<{ path: string }>(MIRRORED_DOCS_SQL, [repo, PENDING_TEST_TOMBSTONES])
    .then(
      ({ rows }) => rows.map((row) => row.path),
      (failure: unknown) => {
        console.warn(
          `[utopia] mirrored documents of ${repo} were not read: ${failure instanceof Error ? failure.message : String(failure)}`,
        );

        return [];
      },
    );
}
