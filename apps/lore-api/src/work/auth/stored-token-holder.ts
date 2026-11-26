// Finds the session whose stored GitHub token acts for a person: their own session when it holds one, else another live session of the same person, found by their GitHub numeric user id. A pairing's session stores no token of its own (FR-424).

import type { Pool } from "pg";

const OWN = `SELECT token_id AS "tokenId" FROM pipeline.user_session_tokens WHERE token_id = $1`;
const HOLDER = `SELECT s.token_id AS "tokenId" FROM pipeline.user_session_tokens s
  JOIN pipeline.api_tokens t ON t.id = s.token_id
  WHERE t.github_id = $1 AND t.revoked_at IS NULL
    AND (t.expires_at IS NULL OR t.expires_at > now())
  ORDER BY (s.token_id = $2) DESC LIMIT 1`;

/** The id of the session row holding the person's stored token, or null when none of their sessions does. */
export async function storedTokenHolder(
  pool: Pool,
  sessionId: string,
  githubId: number | string | null,
): Promise<string | null> {
  const own = await pool.query<{ tokenId: string }>(OWN, [sessionId]);

  if (own.rows[0]) {
    return sessionId;
  }

  if (githubId === null) {
    return null;
  }
  const { rows } = await pool.query<{ tokenId: string }>(HOLDER, [
    githubId,
    sessionId,
  ]);

  return rows[0]?.tokenId ?? null;
}
