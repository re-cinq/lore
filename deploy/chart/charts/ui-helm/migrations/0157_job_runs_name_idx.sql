-- 0157_job_runs_name_idx: a job's last run found through an index on databases that never got one.
--
-- The cron scheduler of the stations service asks for each emitter's last run every 30 seconds
-- (`SELECT started_at FROM pipeline.job_runs WHERE job_name = $1 ORDER BY started_at DESC LIMIT 1`,
-- libs/shared/src/outbound/project/job-runs/job-runs-pg.ts). The baseline declares
-- `idx_job_runs_name` for that read (baseline/04_agent.sql), but no migration ever added it, so a
-- database whose `pipeline.job_runs` holds only its primary key reads the whole table on every
-- lookup. The table gets one row per tick emit and is never pruned.
--
-- Same name and columns as the baseline, so a database that has the index skips the build and a
-- fresh install ends with one index, not two.
--
-- Locking: a plain CREATE INDEX reads the table once and holds writes to it (the scheduler's INSERT
-- and UPDATE of a run row) while it builds; reads go on. On a table of a few million short rows that
-- is seconds. The runner applies each file in one transaction, which rules out CREATE INDEX
-- CONCURRENTLY here. The catalog is read first, so a database that already has a valid index takes
-- no lock on the table at all (CREATE INDEX IF NOT EXISTS would lock it before it looks at the name).
-- `lock_timeout` makes the migration fail, and the deploy with it, when it cannot get its lock within
-- 10 seconds, instead of queueing every write to the table behind it, and `statement_timeout` ends a
-- build that holds writes for more than 2 minutes; either way the hand build below is the way on. An operator who wants no write
-- pause at all builds the index by hand first, which makes this file a no-op:
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_job_runs_name ON pipeline.job_runs (job_name, started_at DESC);
-- A hand build that is still running, or was cancelled, shows as an invalid index of that name. The
-- migration then stops and says what to do, instead of recording itself as applied over an index the
-- planner cannot use.
--
-- Idempotent: a second run finds the valid index and does nothing. `lore` owns the table (the
-- ownership reconcile, see README).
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
   WHERE n.nspname = 'pipeline' AND c.relname = 'idx_job_runs_name';

  IF valid IS NULL THEN
    CREATE INDEX idx_job_runs_name ON pipeline.job_runs (job_name, started_at DESC);
  ELSIF NOT valid THEN
    RAISE EXCEPTION 'pipeline.idx_job_runs_name exists but is invalid (a CONCURRENTLY build that is still running or was cancelled)'
      USING HINT = 'If a CREATE INDEX CONCURRENTLY is still running, wait for it to finish; otherwise run DROP INDEX CONCURRENTLY pipeline.idx_job_runs_name; then deploy again.';
  END IF;
END
$$;
