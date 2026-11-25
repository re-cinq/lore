-- 0147_pairings: a client that holds no credential (a station, a laptop, the editor) asks lore-api for a
-- pairing: a short code the person types on the sign-in page and a secret the client keeps. Only a hash of the
-- secret is stored (FR-426). A pairing not confirmed within ten minutes is refused (FR-421); it yields one
-- session (FR-422), created under the confirming person's lock at the generation the confirming session holds (FR-467).
--
-- Idempotent: IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS lore.pairings (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_code               TEXT NOT NULL UNIQUE,
  secret_hash             TEXT NOT NULL UNIQUE,
  client_kind             TEXT NOT NULL,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at              TIMESTAMPTZ NOT NULL,
  confirmed_at            TIMESTAMPTZ,
  confirmed_session_id    UUID,
  confirmed_github_id     BIGINT,
  confirmed_generation    INTEGER,
  claimed_at              TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS pairings_expires ON lore.pairings (expires_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON lore.pairings TO lore;
