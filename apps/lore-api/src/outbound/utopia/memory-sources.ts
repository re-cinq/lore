// The `memories` and `episodes` api sources of each Utopia base (lore.utopia_memory_sources, migration 0110), with their keys and the memory walk's cursors (specs/utopia-graph-mirror FR16). Like lore.utopia_kind_sources, the keys are credentials no route answers, sealed at rest (FR18.2a).

import type { Pool } from "pg";
import type { UtopiaSource } from "@re-cinq/lore-shared/utopia/utopia-client.js";
import type { StoredSourceIds } from "./kind-sources.js";
import {
  openPushKey,
  pushKeyCipherKey,
  pushKeySealingKey,
  sealOnRead,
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

export interface StoredMemorySource extends UtopiaSource {
  /** Where the walk stopped: an episode walk's `<created_at>|<id>`, a memory pass's last id; null before the first row or between passes. */
  cursor: string | null;
}

/** A base's source of a kind in the knowledge base it pushes to. */
export interface MemorySourceKey {
  base: string;
  kind: MemoryKind;
  kbId: string;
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

/** The base's stored source of a kind in the knowledge base it pushes to, with its push key opened and its cursor; null when there is none or the stored one belongs to another base, whose key is then not opened (FR18.3a). A key read in plain text once sealing has started is sealed where it is stored (FR18.2e). */
export async function memorySourceFor(
  pool: Pool,
  { base, kind, kbId }: MemorySourceKey,
  cipherKey = pushKeyCipherKey(),
  sealingKey = pushKeySealingKey(),
): Promise<StoredMemorySource | null> {
  const row = await storedMemoryRow(pool, base, kind);

  if (row?.kbId !== kbId) {
    return null;
  }
  await sealOnRead(pool, "lore.utopia_memory_sources", row.key, sealingKey);

  return {
    id: row.id,
    key: openPushKey(row.key, cipherKey),
    cursor: row.cursor,
  };
}

/** The base's row of a kind as stored, its push key as it is in the table. */
async function storedMemoryRow(
  pool: Pool,
  base: string,
  kind: MemoryKind,
): Promise<(StoredMemorySource & StoredSourceIds) | undefined> {
  const { rows } = await pool.query<StoredMemorySource & StoredSourceIds>(
    `SELECT source_id AS id, source_key AS key, kb_id AS "kbId", cursor
       FROM lore.utopia_memory_sources WHERE lower(base) = lower($1) AND kind = $2`,
    [base, kind],
  );

  return rows.at(0);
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
