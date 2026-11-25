-- 0147_shared_token_observation: every use of the shared admin token (`LORE_INGEST_TOKEN`) and the one window the 30 days without a use are counted from (FR-120, FR-407). `shared_token_window` holds one row; the migration seeds it with the time it ran, and the heartbeat keeps `heartbeat_at` current so a rollback to a release that records no use shows as a gap (FR-126).

CREATE TABLE IF NOT EXISTS lore.shared_token_uses (
  id BIGSERIAL PRIMARY KEY,
  used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  caller TEXT,
  github_repo_id BIGINT
);

CREATE INDEX IF NOT EXISTS shared_token_uses_used_at_idx
  ON lore.shared_token_uses (used_at DESC);

CREATE TABLE IF NOT EXISTS lore.shared_token_window (
  started_at TIMESTAMPTZ NOT NULL,
  heartbeat_at TIMESTAMPTZ NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS shared_token_window_single_row
  ON lore.shared_token_window ((true));

INSERT INTO lore.shared_token_window (started_at, heartbeat_at)
SELECT now(), now()
WHERE NOT EXISTS (SELECT 1 FROM lore.shared_token_window);
