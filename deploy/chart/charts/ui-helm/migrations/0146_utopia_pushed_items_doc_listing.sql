-- 0146_utopia_pushed_items_doc_listing: each mirrored document's kind and status pill (ADR-052).
--
-- The trace port's Utopia adapter lists a repo's specs and ADRs, and every repo's for the global
-- viewers, from Lore's own record of what it mirrored, since Utopia has no listing across bases.
-- A document's row now says what it is (`spec`, `adr` or `doc`) and the status pill its list shows;
-- both are NULL for a deleted document and for the `code:` and `test:` keys the same table holds.
-- A row written before this migration has none until the document's next push or weekly backfill.
--
-- Idempotent: IF NOT EXISTS. Nullable columns without a default change only the catalog.

ALTER TABLE lore.utopia_pushed_items ADD COLUMN IF NOT EXISTS kind TEXT;
ALTER TABLE lore.utopia_pushed_items ADD COLUMN IF NOT EXISTS status JSONB;
