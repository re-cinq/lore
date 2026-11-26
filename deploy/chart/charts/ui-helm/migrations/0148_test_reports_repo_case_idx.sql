-- 0148_test_reports_repo_case_idx: a repo's test reports found whatever case CI named the repo in (ADR-052).
--
-- The Utopia trace adapter reads the default branch's newest report of a repo with `lower(repo)`, as
-- every other read of a repo does (lore.repos, lore.utopia_pushed_items), and completes it with the
-- newest earlier report that ran each test file the mirror holds, one walk of the branch's reports
-- newest first per file, stopping at the first that ran it. 0069's index is on `repo` as stored, which
-- `lower(repo)` cannot use; this one serves those reads in the same order.
--
-- Idempotent: IF NOT EXISTS. `lore` owns the table (0069). The table holds one row per reported
-- commit and the index only its short keys, so the build is quick; it holds writes to the table
-- while it runs.

CREATE INDEX IF NOT EXISTS test_reports_repo_case_idx
  ON pipeline.test_reports (lower(repo), branch, received_at DESC);
