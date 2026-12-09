-- 0160_coverage_mirror_parts_upload: an owed test-report part is kept once per upload, not once per commit.
--
-- CI sends each upload of a test report under its own id, the same for every chunk and every transport
-- retry of that upload. Before, a part was kept once per (repo, commit, total, seq): a second CI run for
-- the same commit, with as many chunks, was dropped while the first run's parts were still owed, though
-- CI was answered with success. A runner from before the id sends none, kept as '', so its parts are kept
-- once per commit as before.
--
-- This is the first of two steps. It adds the column and the unique index per upload, and keeps the
-- index per commit, which a lore-api from before it names as its conflict target: the migration runs
-- when the chart syncs, before the new lore-api image is out, and a rollback to the old image still
-- finds its index. While both indexes stand, a part is still kept once per commit and the worker
-- orders and records parts as before. A later step drops the index per commit and lets the worker
-- and the coverage ledger tell uploads apart.
--
-- Idempotent: IF NOT EXISTS. `lore` owns the pipeline schema's tables.

ALTER TABLE pipeline.coverage_mirror_parts
  ADD COLUMN IF NOT EXISTS upload_id TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS coverage_mirror_parts_upload_part_idx
  ON pipeline.coverage_mirror_parts (lower(repo), commit_sha, upload_id, total, seq);
