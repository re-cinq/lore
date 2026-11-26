-- 0148_repos_workflow_token_moved: whether the repository has moved to the identity-token workflows (`workflow_moved`) and to its own stored CI token (`token_moved`) (FR-276, FR-306). Both default false, as `webhook_moved` does in 0147.

ALTER TABLE lore.repos ADD COLUMN IF NOT EXISTS workflow_moved BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE lore.repos ADD COLUMN IF NOT EXISTS token_moved BOOLEAN NOT NULL DEFAULT false;
