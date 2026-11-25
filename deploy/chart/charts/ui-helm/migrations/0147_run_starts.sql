-- 0147_run_starts: why and by whom each floor run was started, keyed by the floor's run id, so a credential request is decided by the run's starter (FR-080, FR-160, FR-215).

CREATE TABLE IF NOT EXISTS lore.run_starts (
  run_id          TEXT PRIMARY KEY,
  start_kind      TEXT NOT NULL CHECK (start_kind IN ('person', 'event', 'schedule')),
  actor_github_id BIGINT,
  github_repo_id  BIGINT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT ON lore.run_starts TO lore;
