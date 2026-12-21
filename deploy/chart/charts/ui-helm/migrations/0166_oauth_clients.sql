-- 0166_oauth_clients: the clients registered for the MCP gateway's sign-in (ADR-057 section 4, RFC 7591).
-- A client is public: it holds no secret, so none is stored. Its redirect addresses are the ones lore-api
-- allowed at registration (claude.ai's callback, or a loopback /callback). last_used_at is set by a sign-in,
-- so a client nobody has used for 30 days can be deleted.
--
-- Idempotent: IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS lore.oauth_clients (
  client_id      TEXT PRIMARY KEY,
  client_name    TEXT NOT NULL,
  redirect_uris  TEXT[] NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS oauth_clients_last_used ON lore.oauth_clients (COALESCE(last_used_at, created_at));
GRANT SELECT, INSERT, UPDATE, DELETE ON lore.oauth_clients TO lore;
