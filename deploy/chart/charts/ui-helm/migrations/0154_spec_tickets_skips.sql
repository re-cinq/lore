-- 0154_spec_tickets_skips: merged pull requests that started no spec-tickets run, with why, for the Loops tab and plan page (specs/spec-tickets FR44, FR46, FR47).

CREATE TABLE IF NOT EXISTS lore.spec_tickets_skips (
  repo       TEXT NOT NULL,
  pr_number  INTEGER NOT NULL,
  pr_url     TEXT,
  title      TEXT NOT NULL,
  reason     TEXT NOT NULL,
  detail     TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (repo, pr_number)
);

CREATE INDEX IF NOT EXISTS spec_tickets_skips_repo_created_idx
  ON lore.spec_tickets_skips (repo, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON lore.spec_tickets_skips TO lore;
