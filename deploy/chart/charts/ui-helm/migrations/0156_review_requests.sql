-- 0156_review_requests: the latest review request per pull request and reviewer (a person's login, or a team's slug with is_team), so `lore_review_response_seconds` can measure how long a requested review waited for a person.

CREATE TABLE IF NOT EXISTS lore.review_requests (
  repo         TEXT NOT NULL,
  pr_number    INTEGER NOT NULL,
  reviewer     TEXT NOT NULL,
  is_team      BOOLEAN NOT NULL DEFAULT false,
  requested_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (repo, pr_number, reviewer, is_team)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON lore.review_requests TO lore;
