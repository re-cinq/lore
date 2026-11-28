-- 0155_repos_ingest_secret_deleted: whether the reconciliation job has deleted the Actions secret that the shared admin token's withdrawal left behind in the repository (FR-486, FR-534). Defaults false, as `token_moved` does in 0148, so every identity repository is asked once.

ALTER TABLE lore.repos ADD COLUMN IF NOT EXISTS ingest_secret_deleted BOOLEAN NOT NULL DEFAULT false;
