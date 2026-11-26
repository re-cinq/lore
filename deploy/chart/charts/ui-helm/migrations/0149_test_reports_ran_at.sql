-- 0149_test_reports_ran_at: the commit each test file of a report ran at (ADR-052).
--
-- A report too large for one request arrives in parts that are merged into one row under the
-- envelope's commit, while each part may name an older commit it ran at; a test's `path#ordinal`
-- anchors were counted in the specs at that commit. `ran_at` maps each test file to the full commit id
-- its part named, or to null when the part named none, so the Utopia trace read and the coverage
-- backfill resolve a file's anchors where they were counted. A row written before this column, and a
-- file it does not name, keep the earlier rule: the row's own commit.
--
-- Idempotent: IF NOT EXISTS. A nullable column with no default changes only the catalog, so the
-- table is not rewritten and existing rows stay NULL. `lore` owns the table (0069).

ALTER TABLE pipeline.test_reports ADD COLUMN IF NOT EXISTS ran_at JSONB;
