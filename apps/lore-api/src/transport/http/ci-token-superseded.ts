// A repository's CI token is revoked only after a newer one has been used (#4342): the use of a token that was handed to no person shows that the repository's secret holds it, so the older ones can go.

import type { Pool } from "pg";

/** How long ago an older token must have been minted, and how long it must have gone unused, before the use of a newer one revokes it. A token minted within these hours may still be on its way into the repository's secret, and one used within them is still what some run of the repository sends. */
export const SUPERSEDED_AFTER_HOURS = 24;

/** Revokes the CI tokens of the repository of token $1 that were minted before it, more than $2 hours ago, and have not authenticated in the last $2 hours. `older.created_at < used.created_at` keeps the token that authenticated, and every token minted after it, out of reach; a token handed to a person (`handed_to_person`) revokes nothing by its use; the partial index `api_tokens_repo_ci_active_idx` (migration 0159) finds the repository's active CI tokens. */
export const REVOKE_SUPERSEDED = `UPDATE pipeline.api_tokens AS older SET revoked_at = now()
  FROM pipeline.api_tokens AS used
  WHERE used.id = $1 AND used.kind = 'ci' AND NOT used.handed_to_person
    AND older.kind = 'ci' AND older.revoked_at IS NULL
    AND older.github_repo_id = used.github_repo_id
    AND older.created_at < used.created_at
    AND older.created_at < now() - make_interval(hours => $2::int)
    AND (older.last_used IS NULL OR older.last_used < now() - make_interval(hours => $2::int))`;

/** Called when a CI token that was handed to no person has authenticated. The request it authenticated never depends on this: a failure is logged and the older tokens stay accepted until the next use. */
export async function revokeSupersededCiTokens(
  pool: Pool,
  tokenId: string,
  repository: string,
): Promise<void> {
  try {
    await pool.query(REVOKE_SUPERSEDED, [tokenId, SUPERSEDED_AFTER_HOURS]);
  } catch (error) {
    console.warn(
      `[ci-token] ${repository}: the older CI tokens could not be revoked after a newer one was used; they stay accepted until its next use`,
      error,
    );
  }
}
