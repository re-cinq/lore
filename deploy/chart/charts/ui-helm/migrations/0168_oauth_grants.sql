-- 0168_oauth_grants: the tokens a client of the MCP gateway holds for a person (ADR-057 section 2).
-- One sign-in is one grant: one user row in pipeline.api_tokens, whose token_hash is replaced on every
-- refresh, so the person's stored GitHub token pair stays on that row. The row carries the gateway's
-- address as its audience and the client it was issued to; lore-api's bearer check refuses a row
-- with an audience. A refresh token is kept as a hash; one that was used once is kept in
-- oauth_refresh_spent, and using it again ends the grant.
--
-- Idempotent: IF NOT EXISTS throughout.

ALTER TABLE pipeline.api_tokens ADD COLUMN IF NOT EXISTS audience TEXT;
ALTER TABLE pipeline.api_tokens ADD COLUMN IF NOT EXISTS oauth_client_id TEXT;

CREATE TABLE IF NOT EXISTS lore.oauth_grants (
  grant_id      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_id      UUID NOT NULL UNIQUE REFERENCES pipeline.api_tokens (id) ON DELETE CASCADE,
  client_id     TEXT NOT NULL REFERENCES lore.oauth_clients (client_id) ON DELETE CASCADE,
  refresh_hash  TEXT NOT NULL UNIQUE,
  ends_at       TIMESTAMPTZ NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS oauth_grants_ends ON lore.oauth_grants (ends_at);

CREATE TABLE IF NOT EXISTS lore.oauth_refresh_spent (
  refresh_hash  TEXT PRIMARY KEY,
  grant_id      UUID NOT NULL REFERENCES lore.oauth_grants (grant_id) ON DELETE CASCADE
);

GRANT SELECT, INSERT, UPDATE, DELETE ON lore.oauth_grants TO lore;
GRANT SELECT, INSERT, UPDATE, DELETE ON lore.oauth_refresh_spent TO lore;
