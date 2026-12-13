/** A repo's settings as an object to merge into: SQL NULL and a stored JSON `null` alike read as empty, since `null || {...}` would make an array of them. */
export const STORED_SETTINGS = `(CASE WHEN jsonb_typeof(settings) = 'object' THEN settings ELSE '{}'::jsonb END)`;

/** The named settings block as stored, or an empty one when it is absent or was cleared to null: `null || {…}` would make a JSONB array. */
export function storedBlock(block: string): string {
  return `(CASE WHEN jsonb_typeof(settings->'${block}') = 'object' THEN settings->'${block}' ELSE '{}'::jsonb END)`;
}

/** One top-level key set, the others kept as stored, a column that is no object counting as empty. */
export const SET_KEY_SQL = `UPDATE lore.repos SET settings = jsonb_set(${STORED_SETTINGS}, ARRAY[$2::text], $3::jsonb)
  WHERE full_name = $1`;

/** Merges rather than replaces at BOTH levels — the repo's other settings and the block's own other keys must survive a switch. */
export function blockSwitchSql(block: string): string {
  return `UPDATE lore.repos
            SET settings = ${STORED_SETTINGS}
              || jsonb_build_object('${block}',
                   ${storedBlock(block)}
                     || jsonb_build_object('enabled', $2::boolean))
          WHERE full_name = $1`;
}

/** True for a repo another repo names as its `public_mirror`; `fullNameColumn` is the outer row's name, qualified so the subquery cannot capture it. */
export function isMirrorSql(fullNameColumn: string): string {
  return `EXISTS (SELECT 1 FROM lore.repos publisher WHERE lower(publisher.settings->>'public_mirror') = lower(${fullNameColumn}))`;
}

export const NOT_A_MIRROR_SQL = `NOT ${isMirrorSql("lore.repos.full_name")}`;

/** Joins a repo to its owner's installation row so a paused organization can drop out of a background sweep (FR-584); knowledge reads never use it. */
export const INSTALLATION_JOIN_SQL = `LEFT JOIN lore.github_installations gi ON lower(gi.account_login) = lower(split_part(lore.repos.full_name, '/', 1))`;

/** A repo is listed when its owner's installation is stored and not suspended; an owner with no row is uninstalled and dropped, unless no installation is stored at all (a deployment without the App), as the onboarding gate decides. `TABLE` is Postgres shorthand for `SELECT * FROM`. */
export const ACTIVE_INSTALLATION_SQL = `((gi.account_login IS NOT NULL AND gi.suspended_at IS NULL) OR NOT EXISTS (TABLE lore.github_installations))`;
