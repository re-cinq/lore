-- 0143_api_tokens_github_repo_ids: a person's session records the GitHub numeric ids of the repositories it listed at sign-in, so a repository that takes another's name does not take its access (FR-050).

ALTER TABLE pipeline.api_tokens ADD COLUMN IF NOT EXISTS github_repo_ids TEXT[];
