// The statement items last pushed for each mirrored document (lore.utopia_pushed_items, migration 0123), so the ones a later version no longer has are tombstoned; and each document's kind and status (migration 0146), which the trace reads list documents by.

import type { Pool } from "pg";
import type { DocListing } from "@re-cinq/lore-shared/utopia/mirror-document.js";

export async function pushedItemsFor(
  pool: Pool,
  repo: string,
  path: string,
): Promise<string[]> {
  const { rows } = await pool.query<{ external_ids: string[] }>(
    "SELECT external_ids FROM lore.utopia_pushed_items WHERE lower(repo) = lower($1) AND path = $2",
    [repo, path],
  );

  return rows.at(0)?.external_ids ?? [];
}

/** One row per document, matched on the repo without regard to case, so the latest push replaces the list. */
export async function savePushedItems(
  pool: Pool,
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
    AND (kind IS NOT NULL OR cardinality(external_ids) > 0)
  ORDER BY path COLLATE "C"`;

/** Every document Lore records as mirrored for the repo: listed with a kind, or still holding statement items, as a deleted one whose tombstones failed does; the `code:` and `test:` keys are no documents. A failed read is logged and answers none, so nothing is unmirrored on it. */
export async function mirroredDocPaths(
  pool: Pool,
  repo: string,
): Promise<string[]> {
  return pool.query<{ path: string }>(MIRRORED_DOCS_SQL, [repo]).then(
    ({ rows }) => rows.map((row) => row.path),
    (failure: unknown) => {
      console.warn(
        `[utopia] mirrored documents of ${repo} were not read: ${failure instanceof Error ? failure.message : String(failure)}`,
      );

      return [];
    },
  );
}
