-- 0152_repos_last_error: the error of the last step that failed when a repository was moved (webhook or LORE_CI_AUTH), kept until a later pass replaces or clears it (FR-368). Null means the last pass had no failed step.
ALTER TABLE lore.repos ADD COLUMN IF NOT EXISTS last_error TEXT;
