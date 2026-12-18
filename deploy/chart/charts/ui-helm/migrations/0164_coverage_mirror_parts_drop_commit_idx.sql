-- 0164_coverage_mirror_parts_drop_commit_idx: an owed test-report part is kept once per upload only.
--
-- 0160 added the unique index per upload and left the one per commit in place, for a lore-api that names
-- it as its conflict target. Every release that has this table inserts without a conflict target and
-- reads uploads apart, so the index per commit can go. While it stood, a report CI sent again under a
-- new upload, after a 409, was dropped part by part where its first send was still owed: it kept the
-- first send's place, was mirrored before the report that had overtaken it, and Utopia ended at the
-- older one of the two.
--
-- Locking: DROP INDEX takes an exclusive lock on the table for a moment; `lock_timeout` makes the
-- migration fail, and the deploy with it, when it cannot get the lock within 10 seconds, instead of
-- queueing every write behind it. The unique index per upload serves the same lookups.
-- Until the new lore-api image is out, the running one tells reports apart by commit alone: two uploads
-- of one commit that are both owed in those minutes are sent as one report.
-- Idempotent: IF EXISTS. `lore` owns the pipeline schema's tables.
-- Rollback: only with a later migration that creates the index again, once no commit has two uploads
-- owed, or after deleting the older ones.

SET LOCAL lock_timeout = '10s';

DROP INDEX IF EXISTS pipeline.coverage_mirror_parts_part_idx;
