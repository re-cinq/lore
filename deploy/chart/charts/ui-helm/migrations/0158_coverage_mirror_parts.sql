-- 0158_coverage_mirror_parts: the parts of default-branch test reports that lore-api still owes the Utopia mirror.
--
-- CI sends a test report in file-aligned parts. lore-api keeps each part here before it answers, and a
-- background worker mirrors them to Utopia one at a time per repo, in the order they came, so a restart
-- of lore-api or an outage of Utopia delays the mirror instead of losing the report. A part is deleted
-- once it is mirrored or given up. The lease keeps two lore-api pods off one repo's parts; a pod that
-- stops mid-part lets its lease run out and another one sends the part again, which Utopia takes as the
-- same items. A part CI sends again while it is still owed is kept once.
--
-- Idempotent: IF NOT EXISTS. `lore` owns the pipeline schema's tables.

CREATE TABLE IF NOT EXISTS pipeline.coverage_mirror_parts (
  id               BIGSERIAL PRIMARY KEY,
  repo             TEXT NOT NULL,
  commit_sha       TEXT NOT NULL,
  seq              INTEGER NOT NULL,
  total            INTEGER NOT NULL,
  delta            JSONB NOT NULL,
  arrived_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  lease_owner      TEXT,
  leased_until     TIMESTAMPTZ,
  last_error       TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS coverage_mirror_parts_part_idx
  ON pipeline.coverage_mirror_parts (lower(repo), commit_sha, total, seq);

CREATE INDEX IF NOT EXISTS coverage_mirror_parts_repo_order_idx
  ON pipeline.coverage_mirror_parts (lower(repo), id);
