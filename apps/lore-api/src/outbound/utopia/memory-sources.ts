// The `memories` and `episodes` api sources of each Utopia base (lore.utopia_memory_sources, migration 0110), with their keys and the memory walk's cursors (specs/utopia-graph-mirror FR16). Like lore.utopia_kind_sources, the keys are credentials no route answers, sealed at rest (FR18.2a).

import type { Pool } from "pg";
import type { StoredSource, StoredSourceIds } from "./kind-sources.js";
import {
  openPushKey,
  pushKeyCipherKey,
  pushKeySealingKey,
  sealPushKey,
} from "./push-keys.js";

export type MemoryKind = "memories" | "episodes";

/** A repo's knowledge base, or the org's `<org>/memory` one for the rows no onboarded repo owns. */
export interface MemoryBase {
  name: string;
  repo: boolean;
}

export interface SavedMemorySource {
  base: string;
  kind: MemoryKind;
  kbId: string;
  sourceId: string;
  key: string;
}

/** A source saved again starts its walk over: a new source holds none of the documents the old one did. The key is stored sealed, as a kind source's is. */
export async function saveMemorySource(
  pool: Pool,
  source: SavedMemorySource,
  cipherKey = pushKeySealingKey(),
): Promise<void> {
  await pool.query(
    `INSERT INTO lore.utopia_memory_sources (base, kind, kb_id, source_id, source_key)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT ((lower(base)), kind) DO UPDATE
       SET kb_id = EXCLUDED.kb_id, source_id = EXCLUDED.source_id,
           source_key = EXCLUDED.source_key, cursor = NULL, updated_at = now()`,
    [
      source.base,
      source.kind,
      source.kbId,
      source.sourceId,
      sealPushKey(source.key, cipherKey),
    ],
  );
}

export interface StoredMemorySource extends StoredSource {
  /** Where the walk stopped: an episode walk's `<created_at>|<id>`, a memory pass's last id; null before the first row or between passes. */
  cursor: string | null;
}

/** The stored source's ids for a search that only names it to Utopia: its push key is not read (FR18.2a). */
export async function memorySourceIdsFor(
  pool: Pool,
  base: string,
  kind: MemoryKind,
): Promise<StoredSourceIds | null> {
  const { rows } = await pool.query<StoredSourceIds>(
    `SELECT source_id AS id, kb_id AS "kbId"
       FROM lore.utopia_memory_sources WHERE lower(base) = lower($1) AND kind = $2`,
    [base, kind],
  );

  return rows.at(0) ?? null;
}

/** The stored source with its push key opened, for the push that uses the key. */
export async function memorySourceFor(
  pool: Pool,
  base: string,
  kind: MemoryKind,
  cipherKey = pushKeyCipherKey(),
): Promise<StoredMemorySource | null> {
  const { rows } = await pool.query<StoredMemorySource>(
    `SELECT source_id AS id, source_key AS key, kb_id AS "kbId", cursor
       FROM lore.utopia_memory_sources WHERE lower(base) = lower($1) AND kind = $2`,
    [base, kind],
  );
  const row = rows.at(0);

  return row ? { ...row, key: openPushKey(row.key, cipherKey) } : null;
}

export async function saveMemoryCursor(
  pool: Pool,
  base: string,
  kind: MemoryKind,
  cursor: string | null,
): Promise<void> {
  await pool.query(
    `UPDATE lore.utopia_memory_sources SET cursor = $3, updated_at = now()
      WHERE lower(base) = lower($1) AND kind = $2`,
    [base, kind, cursor],
  );
}
