-- 0151_run_installation_tokens_nullable_token: a revoked or expired row keeps no token, so its stored value is deleted by setting it NULL (FR-458, FR-459).

ALTER TABLE lore.run_installation_tokens ALTER COLUMN encrypted_token DROP NOT NULL;
