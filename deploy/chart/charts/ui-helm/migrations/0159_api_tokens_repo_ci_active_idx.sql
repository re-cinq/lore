-- 0159_api_tokens_repo_ci_active_idx: the active CI tokens of one repository, found through an index (#4342).
--
-- A repository's CI token is revoked only after a newer one has been used: when a CI token that a
-- repository's secret may hold authenticates a request, lore-api revokes the repository's older CI
-- tokens (apps/lore-api/src/transport/http/ci-token-superseded.ts), and a mint revokes some of them
-- too (apps/lore-api/src/work/tokens/repo-ci-token.ts). Both look for the active CI tokens of one
-- repository. Until now only `token_hash` was indexed, so both would read the whole table, the
-- first of them on every such request.
--
-- Locking: a plain CREATE INDEX reads the table once and blocks every write to it while it builds.
-- On this table that includes authentication itself: every request with a stored token stamps
-- `last_used` on its row, so sign-in sessions, service tokens and CI tokens all wait for the build
-- to end, as do mints and revocations. Reads that write nothing go on. The runner applies each
-- file in one transaction, which rules out CREATE INDEX CONCURRENTLY here; this file is separate
-- from 0158 so that 0158's exclusive lock is gone before the build starts. The catalog is read
-- first, so a database that already has a valid index takes no lock on the table at all (CREATE
-- INDEX IF NOT EXISTS would lock it before it looks at the name). `lock_timeout` makes the
-- migration fail, and the deploy with it, when it cannot get its lock within 10 seconds, instead
-- of queueing every write to the table behind it, and `statement_timeout` ends a build that has
-- blocked writes for 2 minutes; either way the hand build below is the way on. An operator who
-- wants no pause at all builds the index by hand first, which makes this file a no-op:
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS api_tokens_repo_ci_active_idx ON pipeline.api_tokens (github_repo_id) WHERE kind = 'ci' AND revoked_at IS NULL;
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
   WHERE n.nspname = 'pipeline' AND c.relname = 'api_tokens_repo_ci_active_idx';

  IF valid IS NULL THEN
    CREATE INDEX api_tokens_repo_ci_active_idx ON pipeline.api_tokens (github_repo_id)
      WHERE kind = 'ci' AND revoked_at IS NULL;
  ELSIF NOT valid THEN
    RAISE EXCEPTION 'pipeline.api_tokens_repo_ci_active_idx exists but is invalid (a CONCURRENTLY build that is still running or was cancelled)'
      USING HINT = 'If a CREATE INDEX CONCURRENTLY is still running, wait for it to finish; otherwise run DROP INDEX CONCURRENTLY pipeline.api_tokens_repo_ci_active_idx; then deploy again.';
  END IF;
END
$$;
