// The statements that resolve a stored bearer to its row for auth.ts. A token issued for the MCP gateway carries the gateway's address as its audience and opens nothing here (ADR-057 section 2); the token the gateway got for it in exchange opens the same row while the row still holds that subject (section 3).

import type { Pool } from "pg";

const RETURNING = `RETURNING id, scopes, kind, name, login, display_name AS "displayName",
                 avatar_url AS "avatarUrl", repos, github_repo_ids, github_id, github_repo_id AS "githubRepoId", handed_to_person AS "handedToPerson", membership_checked_at,
                 repos_refreshed_at AS "reposRefreshedAt",
                 (SELECT encrypted_tokens FROM pipeline.user_session_tokens
                   WHERE token_id = pipeline.api_tokens.id) AS "encryptedTokens",
                 created_at AS "startedAt", expires_at AS "expiresAt"`;

// One UPDATE…RETURNING so a lookup also stamps last_used.
export const LOOKUP_PRINCIPAL_SQL = `UPDATE pipeline.api_tokens SET last_used = now()
       WHERE token_hash = $1 AND revoked_at IS NULL AND audience IS NULL
         AND (expires_at IS NULL OR expires_at > now())
       ${RETURNING}`;

/** The subject an exchanged token was issued for, while the exchange lives. */
const EXCHANGED_SUBJECT_SQL = `SELECT subject_hash AS "subjectHash" FROM lore.oauth_exchanged
       WHERE exchanged_hash = $1 AND expires_at > now()`;

/** The gateway grant's row, by the subject's hash: only while the row still holds that subject. */
const LOOKUP_GRANT_SQL = `UPDATE pipeline.api_tokens SET last_used = now()
       WHERE token_hash = $1 AND revoked_at IS NULL AND audience IS NOT NULL
         AND expires_at > now()
       ${RETURNING}`;

/** The grant row a token the MCP gateway got in exchange stands for, and the subject it was exchanged for; null for any other token. */
export async function grantRowByExchange<R>(
  pool: Pool,
  tokenHash: string,
): Promise<{ row: R; subjectHash: string } | null> {
  const { rows } = await pool.query<{ subjectHash: string }>(
    EXCHANGED_SUBJECT_SQL,
    [tokenHash],
  );
  const subjectHash = rows[0]?.subjectHash;

  if (!subjectHash) {
    return null;
  }
  const grant = await pool.query(LOOKUP_GRANT_SQL, [subjectHash]);
  const row = grant.rows[0] as R | undefined;

  return row ? { row, subjectHash } : null;
}
