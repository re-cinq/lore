// Stores each minted installation token sealed with LORE_USER_TOKEN_ENCRYPTION_KEY before it is handed to the floor, and settles its row in the transaction of the second run-state read (specs/machine-callers-own-credentials FR-453, FR-454, FR-190).

import { runInTransaction, type PgPool } from "@re-cinq/lore-shared";
import { sealSecret } from "./secret-cipher.js";

export type HandoverOutcome = "handed_over" | "marked";

export interface MintedInstallationToken {
  runId: string;
  visitId?: string;
  token: string;
  expiresAt: Date;
}

/** Commits a `minted` row holding the sealed token and returns its id. */
export async function storeMintedToken(
  db: Pick<PgPool, "query">,
  minted: MintedInstallationToken,
  encryptionKey: string,
): Promise<string> {
  const {
    rows: [row],
  } = await db.query(
    `INSERT INTO lore.run_installation_tokens (run_id, visit_id, encrypted_token, expires_at, state)
     VALUES ($1, $2, $3, $4, 'minted') RETURNING id`,
    [
      minted.runId,
      minted.visitId ?? null,
      sealSecret(minted.token, encryptionKey),
      minted.expiresAt,
    ],
  );

  return String(row.id);
}

/** Runs the second run-state read and the row's move out of `minted` in one transaction: `handed_over` while the run is active, `marked` otherwise. Resolves only after COMMIT, so the caller returns the token after it. */
export async function settleHandover(
  db: PgPool,
  id: string,
  isRunActive: () => Promise<boolean>,
): Promise<HandoverOutcome> {
  return runInTransaction(db, async (tx) => {
    const state: HandoverOutcome = (await isRunActive())
      ? "handed_over"
      : "marked";

    await tx.query(
      `UPDATE lore.run_installation_tokens SET state = $2 WHERE id = $1 AND state = 'minted'`,
      [id, state],
    );

    return state;
  });
}

/** The runs that still hold a `minted` or `handed_over` token that has not expired (specs/machine-callers-own-credentials FR-455). */
export async function runIdsWithLiveTokens(
  db: Pick<PgPool, "query">,
): Promise<string[]> {
  const { rows } = await db.query(
    `SELECT DISTINCT run_id FROM lore.run_installation_tokens
     WHERE state IN ('minted', 'handed_over') AND expires_at > NOW()`,
  );

  return rows.map((row) => String(row.run_id));
}

/** Moves every unrevoked, unexpired row of a run to `marked` (FR-479, FR-480, FR-482). */
export async function markRunTokens(
  db: Pick<PgPool, "query">,
  runId: string,
): Promise<number> {
  const { rows } = await db.query(
    `UPDATE lore.run_installation_tokens SET state = 'marked'
     WHERE run_id = $1 AND state IN ('minted', 'handed_over') AND expires_at > NOW()
     RETURNING id`,
    [runId],
  );

  return rows.length;
}

export interface MarkedToken {
  id: string;
  encryptedToken: string;
  expiresAt: Date;
}

/** The `marked` rows whose token has not yet expired, oldest first; the worker reads them anew each pass, so a restart loses nothing (FR-456, FR-460). */
export async function listMarkedTokens(
  db: Pick<PgPool, "query">,
): Promise<MarkedToken[]> {
  const { rows } = await db.query(
    `SELECT id, encrypted_token, expires_at FROM lore.run_installation_tokens
     WHERE state = 'marked' AND encrypted_token IS NOT NULL AND expires_at > NOW()
     ORDER BY id`,
  );

  return rows.map((row) => ({
    id: String(row.id),
    encryptedToken: String(row.encrypted_token),
    expiresAt: new Date(row.expires_at as string | number | Date),
  }));
}

/** Moves a `marked` row to `revoked` and deletes its stored token, once GitHub confirmed (FR-458). */
export async function markTokenRevoked(
  db: Pick<PgPool, "query">,
  id: string,
): Promise<void> {
  await db.query(
    `UPDATE lore.run_installation_tokens SET state = 'revoked', encrypted_token = NULL
     WHERE id = $1 AND state = 'marked'`,
    [id],
  );
}

/** Moves every unrevoked row past its expiry to `expired` and deletes its stored token, whatever its state; returns how many (FR-459). */
export async function expirePastExpiryTokens(
  db: Pick<PgPool, "query">,
): Promise<number> {
  const { rows } = await db.query(
    `UPDATE lore.run_installation_tokens SET state = 'expired', encrypted_token = NULL
     WHERE state IN ('minted', 'handed_over', 'marked') AND expires_at <= NOW()
     RETURNING id`,
  );

  return rows.length;
}
