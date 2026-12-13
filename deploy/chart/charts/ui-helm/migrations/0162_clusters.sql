-- One row per cluster Lore knows, keyed by the floor it joined (FR9).
CREATE TABLE IF NOT EXISTS lore.clusters (
  floor_url text NOT NULL,
  id text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (floor_url, id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON lore.clusters TO lore;
