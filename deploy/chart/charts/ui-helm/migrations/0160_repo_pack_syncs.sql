-- 0160_repo_pack_syncs: one row per repository — the last sync of its `.lore/` pack: the default
-- branch commit applied, what the layers below were then, what the pack contributed, the files it
-- refused and the last error (specs/repo-packs FR-RP-09). A second sync replaces the row.

CREATE TABLE IF NOT EXISTS lore.repo_pack_syncs (
  repo          TEXT        PRIMARY KEY,
  commit_sha    TEXT,
  below_version TEXT,
  applied_at    TIMESTAMPTZ,
  agents        JSONB       NOT NULL DEFAULT '[]',
  skills        JSONB       NOT NULL DEFAULT '[]',
  lines         JSONB       NOT NULL DEFAULT '[]',
  refused_files JSONB       NOT NULL DEFAULT '[]',
  error         TEXT,
  error_at      TIMESTAMPTZ
);

GRANT SELECT, INSERT, UPDATE, DELETE ON lore.repo_pack_syncs TO lore;
