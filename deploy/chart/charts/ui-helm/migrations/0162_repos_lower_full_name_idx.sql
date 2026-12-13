-- 0162_repos_lower_full_name_idx: a repository found by its name in any case, through an index.
--
-- The Utopia mirror finds the row a repository's name holds whatever case an ingest spelled it in
-- (specs/utopia-graph-mirror FR22.15): `heldRepo` and the held-row writes in
-- apps/lore-api/src/outbound/utopia/utopia-repo-name.ts compare `lower(full_name)`, as do the
-- edge-state reads and `changeEdgeStates`. The unique index on `full_name` does not serve that
-- comparison, so each mirrored ingest reads the whole table. This expression index does; it is not
-- unique, as two repositories whose names differ only in case can be held.
--
-- Locking: a plain CREATE INDEX reads the table once and blocks every write to it while it builds:
-- onboarding, settings saves and the mirror's cursor writes wait. Reads go on. The runner applies
-- each file in one transaction, which rules out CREATE INDEX CONCURRENTLY here. The table holds one
-- row per repository, so the build takes milliseconds. As in 0159, the catalog is read first, so a
-- database that already has a valid index takes no lock on the table at all; `lock_timeout` makes
-- the migration fail, and the deploy with it, when it cannot get its lock within 10 seconds,
-- instead of queueing every write behind it, and `statement_timeout` ends a build that blocked
-- writes for 2 minutes. An operator who wants no pause at all builds the index by hand first,
-- which makes this file a no-op:
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS repos_lower_full_name_idx ON lore.repos (lower(full_name));
-- A hand build that is still running, or was cancelled, shows as an invalid index of that name. The
-- migration then stops and says what to do, instead of recording itself as applied over an index the
-- planner cannot use.
--
-- Idempotent: a second run finds the valid index and does nothing. `lore` owns the table.
-- Rollback: once this ran, take it back only with a later migration that drops the index.

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '2min';

DO $$
DECLARE
  valid BOOLEAN;
BEGIN
  SELECT i.indisvalid INTO valid
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'lore' AND c.relname = 'repos_lower_full_name_idx';

  IF valid IS NULL THEN
    CREATE INDEX repos_lower_full_name_idx ON lore.repos (lower(full_name));
  ELSIF NOT valid THEN
    RAISE EXCEPTION 'lore.repos_lower_full_name_idx exists but is invalid (a CONCURRENTLY build that is still running or was cancelled)'
      USING HINT = 'If a CREATE INDEX CONCURRENTLY is still running, wait for it to finish; otherwise run DROP INDEX CONCURRENTLY lore.repos_lower_full_name_idx; then deploy again.';
  END IF;
END
$$;
