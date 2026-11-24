// The Utopia push keys Lore stores are sealed at rest with the deployment's token encryption key, the one the stored GitHub token pairs use (specs/utopia-graph-mirror FR18.2a). A row stored before keys were sealed reads as it is until sealPushKeys seals it, and openPushKeys turns sealed rows back into plain ones for a rollback (FR18.2d).

import type { Pool, PoolClient } from "pg";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { isSealedSecret, openSecret, sealSecret } from "../secret-cipher.js";

/** Every table that holds a push key in `source_key`; lore.utopia_sources is the old per-repo table migration 0116 copied from. */
const PUSH_KEY_TABLES = [
  "lore.utopia_kind_sources",
  "lore.utopia_memory_sources",
  "lore.utopia_sources",
] as const;

type PushKeyTable = (typeof PUSH_KEY_TABLES)[number];

/** How long one pass over a table may wait for a row lock, so a locked row fails the pass instead of holding it. */
const LOCK_TIMEOUT = "5s";

/** How long any one statement of a pass may run. */
const STATEMENT_TIMEOUT = "15s";

const LABEL = "Utopia push key";

/** The deployment's token encryption key, or undefined when it sets none, or only whitespace, as boot-env reads it. */
export function pushKeyCipherKey(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const key = env.LORE_USER_TOKEN_ENCRYPTION_KEY;

  return key?.trim() ? key : undefined;
}

/** True when LORE_UTOPIA_PUSH_KEYS_PLAIN asks for the keys to be kept as Utopia hands them out, the way back before a rollback. */
export function pushKeysKeptPlain(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.LORE_UTOPIA_PUSH_KEYS_PLAIN?.trim() === "1";
}

/** Whether this process seals the keys it writes: off until the boot step's delay has passed, so the pod a rolling update replaces never reads a sealed key written meanwhile (FR18.2c). */
const sealing = { started: false };

/** Called by the boot step once its delay has passed, just before it seals the keys stored meanwhile. */
export function startSealingNewPushKeys(): void {
  sealing.started = true;
}

/** Back to the state of a process that has just started. */
export function resetPushKeySealing(): void {
  sealing.started = false;
}

/** The key new push keys are sealed under: none before the boot step's delay has passed or while the deployment keeps them plain. */
export function pushKeySealingKey(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  return sealing.started && !pushKeysKeptPlain(env)
    ? pushKeyCipherKey(env)
    : undefined;
}

export function sealPushKey(
  pushKey: string,
  cipherKey: string | undefined,
): string {
  return cipherKey ? sealSecret(pushKey, cipherKey) : pushKey;
}

/** A sealed key is opened; a key stored before keys were sealed is answered as it is. */
export function openPushKey(
  stored: string,
  cipherKey: string | undefined,
): string {
  if (!isSealedSecret(stored)) {
    return stored;
  }
  enforceTrue(
    cipherKey,
    Error,
    "a stored Utopia push key is encrypted and LORE_USER_TOKEN_ENCRYPTION_KEY is not set",
  );

  return openSecret(stored, cipherKey!, LABEL);
}

/** Seals every push key still stored in plain text and answers how many rows it sealed; a sealed key is left as it is, so a second run seals nothing. */
export function sealPushKeys(pool: Pool, cipherKey: string): Promise<number> {
  return rewriteAll(pool, (stored) =>
    isSealedSecret(stored) ? null : sealSecret(stored, cipherKey),
  );
}

/** Opens every sealed push key back to plain text and answers how many rows it opened; a plain key is left as it is, so a second run opens nothing. */
export function openPushKeys(pool: Pool, cipherKey: string): Promise<number> {
  return rewriteAll(pool, (stored) =>
    isSealedSecret(stored) ? openSecret(stored, cipherKey, LABEL) : null,
  );
}

/** The new value of a stored key, or null to leave it as it is. */
type Rewrite = (stored: string) => string | null;

async function rewriteAll(pool: Pool, rewrite: Rewrite): Promise<number> {
  let rewritten = 0;

  for (const table of PUSH_KEY_TABLES) {
    rewritten += await rewriteTable(pool, table, rewrite);
  }

  return rewritten;
}

/** One transaction per table under LOCK_TIMEOUT and STATEMENT_TIMEOUT. A row is replaced only while it still holds the value read, so a source saved meanwhile is kept. */
async function rewriteTable(
  pool: Pool,
  table: PushKeyTable,
  rewrite: Rewrite,
): Promise<number> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
    await client.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`);
    const rewritten = await rewriteRows(client, table, rewrite);

    await client.query("COMMIT");

    return rewritten;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

async function rewriteRows(
  client: PoolClient,
  table: PushKeyTable,
  rewrite: Rewrite,
): Promise<number> {
  const { rows } = await client.query<{ key: string }>(
    `SELECT DISTINCT source_key AS key FROM ${table}`,
  );
  let rewritten = 0;

  for (const { key } of rows) {
    rewritten += await rewriteKey(client, table, key, rewrite(key));
  }

  return rewritten;
}

/** Replaces the key in the rows that still hold it, and answers how many it replaced; none when there is no replacement. */
async function rewriteKey(
  client: PoolClient,
  table: PushKeyTable,
  stored: string,
  replacement: string | null,
): Promise<number> {
  if (replacement === null) {
    return 0;
  }
  const { rowCount } = await client.query(
    `UPDATE ${table} SET source_key = $2 WHERE source_key = $1`,
    [stored, replacement],
  );

  return rowCount ?? 0;
}
