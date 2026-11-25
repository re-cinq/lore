-- 0147_repos_webhook_secrets: each repository's own webhook signing secret, sealed with LORE_USER_TOKEN_ENCRYPTION_KEY and kept against the repository's GitHub numeric id (`github_id`), and whether the repository has moved to it (FR-110, FR-115, FR-374). Null means no own secret yet; `webhook_moved` false keeps LORE_WEBHOOK_SECRET accepted for the repository.

ALTER TABLE lore.repos ADD COLUMN IF NOT EXISTS webhook_secret TEXT;
ALTER TABLE lore.repos ADD COLUMN IF NOT EXISTS webhook_moved BOOLEAN NOT NULL DEFAULT false;
