-- 0150_run_installation_tokens: each installation token lore-api mints for a floor run, sealed with the user-token key, so a token handed over while its run ended can still be revoked (FR-453, FR-454, FR-190).

CREATE TABLE IF NOT EXISTS lore.run_installation_tokens (
  id              BIGSERIAL PRIMARY KEY,
  run_id          TEXT NOT NULL,
  visit_id        TEXT,
  encrypted_token TEXT NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  state           TEXT NOT NULL DEFAULT 'minted' CHECK (state IN ('minted', 'handed_over', 'marked', 'revoked', 'expired')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS run_installation_tokens_run_idx ON lore.run_installation_tokens (run_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON lore.run_installation_tokens TO lore;
GRANT USAGE, SELECT ON SEQUENCE lore.run_installation_tokens_id_seq TO lore;
