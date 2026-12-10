-- The most recent complete Utopia backfill, whether run by the station or by hand.
ALTER TABLE lore.repos ADD COLUMN IF NOT EXISTS utopia_backfilled_at TIMESTAMPTZ;
