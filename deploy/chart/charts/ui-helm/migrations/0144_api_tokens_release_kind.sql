-- 0144_api_tokens_release_kind: a minted token carries a mark of the kind of release that made it, so a rollback revokes exactly the tokens minted since the upgrade (FR-062, FR-068).

ALTER TABLE pipeline.api_tokens ADD COLUMN IF NOT EXISTS release_kind TEXT;
