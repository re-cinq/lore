-- 0144_repos_default_branch: the repository's default branch as GitHub names it, which a stored CI key and an identity token carry (FR-078, FR-157). A nullable column without a default changes only the catalog, so the table is not rewritten; a row without it is taken to use "main".

ALTER TABLE lore.repos ADD COLUMN IF NOT EXISTS default_branch TEXT;
