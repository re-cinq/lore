// Persists each web session's encrypted GitHub App token pair keyed by its pipeline.api_tokens row.

import type { PgPool } from "@re-cinq/lore-shared";
import {
  USER_SESSION_TOKEN_COLUMNS as COLUMNS,
  USER_SESSION_TOKEN_TABLE as TABLE,
} from "@re-cinq/lore-shared/models/user-session-token.js";

const INSERT = `INSERT INTO ${TABLE} (${COLUMNS.tokenId}, ${COLUMNS.encryptedTokens}, ${COLUMNS.accessTokenExpiresAt}, ${COLUMNS.refreshTokenExpiresAt})
  VALUES ($1, $2, $3, $4)`;

export interface StoredTokens {
  encryptedTokens: string;
  accessTokenExpiresAt: Date | null;
  refreshTokenExpiresAt: Date | null;
}

/** One row holds the sealed pair and the expiry of each token in it (FR-220, FR-221). */
export async function storeUserSessionTokens(
  db: PgPool,
  tokenId: string,
  tokens: StoredTokens,
): Promise<void> {
  await db.query(INSERT, [
    tokenId,
    tokens.encryptedTokens,
    tokens.accessTokenExpiresAt,
    tokens.refreshTokenExpiresAt,
  ]);
}

// A gateway grant's row lapses every hour between refreshes; its pair stays until the grant ends (ADR-057 section 2).
const DELETE_EXPIRED = `DELETE FROM ${TABLE}
  WHERE ${COLUMNS.tokenId} IN (SELECT id FROM pipeline.api_tokens WHERE expires_at < $1)
    AND ${COLUMNS.tokenId} NOT IN (SELECT token_id FROM lore.oauth_grants WHERE ends_at > $1)`;

/** Drops the stored pair of every session whose token row has expired, but not of a gateway grant still running; running it again changes nothing more (FR-021). */
export async function deleteExpiredSessionTokens(db: PgPool): Promise<void> {
  await db.query(DELETE_EXPIRED, [new Date()]);
}
