-- The test mirror's exact range values, indexed by covered source file. An
-- empty source_path marks a complete projection, including files with no ranges.
CREATE TABLE IF NOT EXISTS lore.utopia_coverage_by_file (
  repo text NOT NULL,
  test_key text NOT NULL,
  source_path text NOT NULL,
  ranges jsonb NOT NULL,
  recorded_at timestamptz NOT NULL,
  PRIMARY KEY (repo, test_key, source_path)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON lore.utopia_coverage_by_file TO lore;
