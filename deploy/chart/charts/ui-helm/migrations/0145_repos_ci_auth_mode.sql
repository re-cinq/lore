-- 0145_repos_ci_auth_mode: how the repository's CI authenticates to lore-api, `identity` or `token` (FR-484). A nullable column without a default changes only the catalog; null means the repository was onboarded before this release and has not been moved.

ALTER TABLE lore.repos ADD COLUMN IF NOT EXISTS ci_auth_mode TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'repos_ci_auth_mode_check'
  ) THEN
    ALTER TABLE lore.repos
      ADD CONSTRAINT repos_ci_auth_mode_check CHECK (ci_auth_mode IN ('identity', 'token'));
  END IF;
END $$;
