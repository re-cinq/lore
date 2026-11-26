// The Utopia push keys Lore stores are sealed at rest with the deployment's token encryption key, the one the stored GitHub token pairs use (specs/utopia-graph-mirror FR18.2a). A row stored before keys were sealed reads as it is until sealPushKeys seals it, and openPushKeys turns sealed rows back into plain ones for a rollback (FR18.2d).

import type { Pool, PoolClient } from "pg";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { isSealedSecret, openSecret, sealSecret } from "../secret-cipher.js";

export type PushKeyTable =
  | "lore.utopia_kind_sources"
  | "lore.utopia_memory_sources"
  | "lore.utopia_sources";

/** A table that holds a push key in `source_key`, and the column naming the repo or base a row belongs to. */
interface PushKeyRows {
  table: PushKeyTable;
  owner: "repo" | "base";
}

/** Every table that holds a push key; lore.utopia_sources is the old per-repo table migration 0116 copied from. */
const PUSH_KEY_TABLES: readonly PushKeyRows[] = [
  { table: "lore.utopia_kind_sources", owner: "repo" },
  { table: "lore.utopia_memory_sources", owner: "base" },
  { table: "lore.utopia_sources", owner: "repo" },
];

/** The repos and bases a pass rewrites, as a LIKE pattern on their names; null for every row, which is what lore-api's boot step passes. */
export type PushKeyOwners = string | null;

/** How long a transaction may wait for a row lock, and how long any one of its statements may run, so a locked row fails it instead of holding it. */
interface Limits {
  lock: string;
  statement: string;
}

/** One pass over a table. */
const PASS_LIMITS: Limits = { lock: "5s", statement: "15s" };

/** Sealing a key a push has read: short, since the push already holds a usable key and waits for this write (FR18.2e). */
const READ_LIMITS: Limits = { lock: "1s", statement: "5s" };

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

/** A key read in plain text once this process seals new writes is sealed where the table still holds it, so a save that took its key just before the switch and committed after the backlog pass read the table does not stay plain until the next boot (FR18.2e). The write waits at most READ_LIMITS for a row another transaction holds; a failure or a timeout is logged, and the read goes on with the key it read. */
export async function sealOnRead(
  pool: Pool,
  table: PushKeyTable,
  stored: string,
  sealingKey: string | undefined,
): Promise<void> {
  if (!sealingKey || isSealedSecret(stored)) {
    return;
  }
  const sql = `UPDATE ${table} SET source_key = $2 WHERE source_key = $1`;
  const sealed = sealSecret(stored, sealingKey);

  await withinLimits(pool, READ_LIMITS, (client) =>
    client.query(sql, [stored, sealed]),
  ).catch((err: unknown) => console.error(SEAL_ON_READ_FAILED, err));
}

const SEAL_ON_READ_FAILED =
  "[utopia] sealing a push key read in plain text failed, the next boot seals it:";

/** Seals every push key still stored in plain text, of every row or only of the owners named, and answers how many rows it sealed; a sealed key is left as it is, so a second run seals nothing. */
export function sealPushKeys(
  pool: Pool,
  cipherKey: string,
  owners: PushKeyOwners = null,
): Promise<number> {
  return rewriteAll(pool, owners, (stored) =>
    isSealedSecret(stored) ? null : sealSecret(stored, cipherKey),
  );
}

/** Opens every sealed push key back to plain text, of every row or only of the owners named, and answers how many rows it opened; a plain key is left as it is, so a second run opens nothing. */
export function openPushKeys(
  pool: Pool,
  cipherKey: string,
  owners: PushKeyOwners = null,
): Promise<number> {
  return rewriteAll(pool, owners, (stored) =>
    isSealedSecret(stored) ? openSecret(stored, cipherKey, LABEL) : null,
  );
}

/** The new value of a stored key, or null to leave it as it is. */
type Rewrite = (stored: string) => string | null;

/** One table's pass: the rows it covers and what it makes of each key. */
interface TablePass {
  rows: PushKeyRows;
  owners: PushKeyOwners;
  rewrite: Rewrite;
}

async function rewriteAll(
  pool: Pool,
  owners: PushKeyOwners,
  rewrite: Rewrite,
): Promise<number> {
  let rewritten = 0;

  for (const rows of PUSH_KEY_TABLES) {
    rewritten += await rewriteTable(pool, { rows, owners, rewrite });
  }

  return rewritten;
}

/** One transaction per table under PASS_LIMITS. A row is replaced only while it still holds the value read, so a source saved meanwhile is kept. */
function rewriteTable(pool: Pool, pass: TablePass): Promise<number> {
  return withinLimits(pool, PASS_LIMITS, (client) => rewriteRows(client, pass));
}

/** Runs the work in one transaction of its own under the limits, rolled back when it fails. */
async function withinLimits<T>(
  pool: Pool,
  limits: Limits,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL lock_timeout = '${limits.lock}'`);
    await client.query(`SET LOCAL statement_timeout = '${limits.statement}'`);
    const done = await work(client);

    await client.query("COMMIT");

    return done;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

async function rewriteRows(
  client: PoolClient,
  pass: TablePass,
): Promise<number> {
  const { table, owner } = pass.rows;
  const { rows } = await client.query<{ key: string }>(
    `SELECT DISTINCT source_key AS key FROM ${table}
      WHERE $1::text IS NULL OR ${owner} LIKE $1`,
    [pass.owners],
  );
  let rewritten = 0;

  for (const { key } of rows) {
    rewritten += await rewriteKey(client, pass, key);
  }

  return rewritten;
}

/** Replaces the key in the pass's rows that still hold it, and answers how many it replaced; none when there is no replacement. */
async function rewriteKey(
  client: PoolClient,
  { rows: { table, owner }, owners, rewrite }: TablePass,
  stored: string,
): Promise<number> {
  const replacement = rewrite(stored);

  if (replacement === null) {
    return 0;
  }
  const { rowCount } = await client.query(
    `UPDATE ${table} SET source_key = $2
      WHERE source_key = $1 AND ($3::text IS NULL OR ${owner} LIKE $3)`,
    [stored, replacement, owners],
  );

  return rowCount ?? 0;
}
