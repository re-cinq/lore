// The Utopia source of each mirrored kind of each repo (lore.utopia_kind_sources, migration 0114, specs/utopia-graph-mirror FR18). The keys are credentials no route answers, so they are kept apart from lore.repos.settings, which read-scope routes serve whole, and sealed at rest (FR18.2a).

import type { Pool } from "pg";
import type { UtopiaSource } from "@re-cinq/lore-shared/utopia/utopia-client.js";
import {
  openPushKey,
  pushKeyCipherKey,
  pushKeySealingKey,
  sealOnRead,
  sealPushKey,
} from "./push-keys.js";

/** A stored source's id and the knowledge base it belongs to, read without its push key. */
export interface StoredSourceIds {
  id: string;
  kbId: string;
}

/** A source and the knowledge base it belongs to, so a source is reused only in the base it was made in. */
export interface StoredSource extends UtopiaSource {
  kbId: string;
}

/** `github` held issues, pull requests, tags and releases together until each got a source of its own; nothing is pushed to it now. */
export type MirrorKind =
  | "docs"
  | "test-coverage"
  | "git-history"
  | "github"
  | "issues"
  | "pull-requests"
  | "releases";

/** The kinds whose text is searched but never mined for entities: extraction over issues, pull requests and commits only fed Utopia's duplicate-review queue (ADR-052). */
export const EXTRACTION_OFF_KINDS: readonly MirrorKind[] = [
  "git-history",
  "github",
  "issues",
  "pull-requests",
  "releases",
];

export interface KindSourceKey {
  repo: string;
  kind: MirrorKind;
  kbId: string;
}

/** One row per repo and kind, matched without regard to case, so a source saved again replaces the key the row held. The key is stored sealed under the deployment's token encryption key when it sets one and does not keep keys plain. */
export async function saveKindSource(
  pool: Pool,
  { repo, kind, kbId }: KindSourceKey,
  source: UtopiaSource,
  cipherKey = pushKeySealingKey(),
): Promise<void> {
  await pool.query(
    `INSERT INTO lore.utopia_kind_sources (repo, kind, kb_id, source_id, source_key)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT ((lower(repo)), kind) DO UPDATE
       SET kb_id = EXCLUDED.kb_id, source_id = EXCLUDED.source_id,
           source_key = EXCLUDED.source_key, updated_at = now()`,
    [repo, kind, kbId, source.id, sealPushKey(source.key, cipherKey)],
  );
}

/** The stored source's ids for a caller that only names it to Utopia: its push key is not read, so no token encryption key is needed (FR18.2a). */
export async function kindSourceIdsFor(
  pool: Pool,
  repo: string,
  kind: MirrorKind,
): Promise<StoredSourceIds | null> {
  const { rows } = await pool.query<StoredSourceIds>(
    `SELECT source_id AS id, kb_id AS "kbId"
       FROM lore.utopia_kind_sources WHERE lower(repo) = lower($1) AND kind = $2`,
    [repo, kind],
  );

  return rows.at(0) ?? null;
}

/** The repo's stored source of a kind in the knowledge base it pushes to, with its push key opened for the push that uses it; null when there is none or the stored one belongs to another base, whose key is then not opened, so it is replaced even when its key cannot be opened any more (FR18.3a). A key read in plain text once sealing has started is sealed where it is stored (FR18.2e). */
export async function kindSourceFor(
  pool: Pool,
  { repo, kind, kbId }: KindSourceKey,
  cipherKey = pushKeyCipherKey(),
  sealingKey = pushKeySealingKey(),
): Promise<UtopiaSource | null> {
  const { rows } = await pool.query<StoredSource>(
    `SELECT source_id AS id, source_key AS key, kb_id AS "kbId"
       FROM lore.utopia_kind_sources WHERE lower(repo) = lower($1) AND kind = $2`,
    [repo, kind],
  );
  const row = rows.at(0);

  if (row?.kbId !== kbId) {
    return null;
  }
  await sealOnRead(pool, "lore.utopia_kind_sources", row.key, sealingKey);

  return { id: row.id, key: openPushKey(row.key, cipherKey) };
}

/** Forgets the repo's source of a kind, after the source itself was deleted in Utopia. */
export async function deleteKindSource(
  pool: Pool,
  repo: string,
  kind: MirrorKind,
): Promise<void> {
  await pool.query(
    "DELETE FROM lore.utopia_kind_sources WHERE lower(repo) = lower($1) AND kind = $2",
    [repo, kind],
  );
}
