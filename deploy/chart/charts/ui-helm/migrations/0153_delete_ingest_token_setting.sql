-- 0153_delete_ingest_token_setting: removes the stored shared admin token copy a Settings page save once left in lore.settings (FR-404). Nothing reads the row, and the delete touches no other key, so a second run changes nothing.
DELETE FROM lore.settings WHERE key = 'ingest_token';
