-- 0167_oauth_authorizations: one row per sign-in a client of the MCP gateway starts (ADR-057 section 5).
-- The row is opened when the person sees the consent page, marked when they approve, and given the hash
-- of a one-time code when GitHub brings them back; the code lives one minute. Only hashes of the request
-- id and the code are stored. A login handoff of phase 'oauth' holds the signed-in person for that code,
-- apart from the web UI's 'redeem' codes, so /api/auth/redeem cannot take it.
--
-- Idempotent: IF NOT EXISTS, and the phase check is dropped and added again.

ALTER TABLE lore.login_handoffs DROP CONSTRAINT IF EXISTS login_handoffs_phase_check;
ALTER TABLE lore.login_handoffs ADD CONSTRAINT login_handoffs_phase_check
  CHECK (phase IN ('state', 'redeem', 'oauth'));

CREATE TABLE IF NOT EXISTS lore.oauth_authorizations (
  request_hash     TEXT PRIMARY KEY,
  client_id        TEXT NOT NULL REFERENCES lore.oauth_clients (client_id) ON DELETE CASCADE,
  redirect_uri     TEXT NOT NULL,
  code_challenge   TEXT NOT NULL,
  resource         TEXT NOT NULL,
  client_state     TEXT,
  approved_at      TIMESTAMPTZ,
  expires_at       TIMESTAMPTZ NOT NULL,
  code_hash        TEXT UNIQUE,
  code_expires_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS oauth_authorizations_expires ON lore.oauth_authorizations (expires_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON lore.oauth_authorizations TO lore;
