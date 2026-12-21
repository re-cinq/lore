-- 0169_oauth_exchanged: the lore-api tokens the MCP gateway holds for a person (ADR-057 section 3).
-- The gateway trades a person's access token (subject) at the token endpoint for a token of its own
-- that lives 15 minutes and no longer than the subject. Each row points at the grant's row in
-- pipeline.api_tokens and keeps the subject's hash: once a refresh replaces the subject, the
-- exchanged token stops working with it. Only hashes are stored.
--
-- Idempotent: IF NOT EXISTS throughout.

CREATE TABLE IF NOT EXISTS lore.oauth_exchanged (
  exchanged_hash  TEXT PRIMARY KEY,
  token_id        UUID NOT NULL REFERENCES pipeline.api_tokens (id) ON DELETE CASCADE,
  subject_hash    TEXT NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS oauth_exchanged_expires ON lore.oauth_exchanged (expires_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON lore.oauth_exchanged TO lore;
