// One pass at a time per repository (#4340, "Decided after review" point 2): the workflow step holds a Postgres advisory lock from before its first read to after its last write, so a second delivery of the same tick, a manual run of the station or a request for one repository cannot cut the branch under a pass that is committing to it.
import { onboardLockKey } from "@re-cinq/lore-shared";
import type { Pool, PoolClient } from "pg";

/** The lock's name: one per repository, whatever case its name is written in. */
export function workflowLockKey(repo: string): string {
  return `lore.workflow-update:${repo.toLowerCase()}`;
}

export type Locked<Value> = { held: true; value: Value } | { held: false };

const TRY_LOCK =
  "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked";
const UNLOCK = "SELECT pg_advisory_unlock(hashtextextended($1, 0))";
// Onboarding's own key, hashed as onboarding hashes it: a submission takes `pg_advisory_xact_lock(hashtext(onboardLockKey(repo)))` in the transaction that reads the onboarding state and writes its task (lore-api, repo-onboard.ts).
const TRY_ONBOARDING = "SELECT pg_try_advisory_lock(hashtext($1)) AS locked";
const UNLOCK_ONBOARDING = "SELECT pg_advisory_unlock(hashtext($1))";

/** What the step can ask of the session that holds its lock. */
export interface WorkflowLockSession {
  /** Try-takes the key onboarding submissions for the repository serialize on, on the lock's own connection, and keeps it until the step ends. True: no submission is under way, and one that arrives now waits, the few seconds the step's writes take, until the step has ended, so the onboarding state the step reads next cannot change under its writes. False: a submission holds the key. Asked again, it answers what it answered first. */
  holdOnboarding(): Promise<boolean>;
}

/** Runs `step` while holding the repository's lock, or answers `held: false` without running it when another session holds the lock: the repository is left to the holder. The lock is the session's, not a transaction's, so the GitHub calls of the step keep no transaction open; it lives on one connection taken out of the pool for the step. */
export async function withWorkflowLock<Value>(
  pool: Pool,
  repo: string,
  step: (session: WorkflowLockSession) => Promise<Value>,
): Promise<Locked<Value>> {
  const key = workflowLockKey(repo);
  const client = await pool.connect();

  if (!(await taken(client, key))) {
    client.release();

    return { held: false };
  }

  const onboarding = onboardingHold(client, repo);

  try {
    return { held: true, value: await step(onboarding.session) };
  } finally {
    await unlocked(client, onboarding.owed, [UNLOCK, key]);
  }
}

type Unlock = [sql: string, key: string];

/** The onboarding key of the session: tried at most once, when the step first asks. `owed` names its unlock only when it was taken, and rejects when the try itself failed: the key's state is then unknown, and the connection is discarded. */
function onboardingHold(client: PoolClient, repo: string) {
  const key = onboardLockKey(repo);
  let asked: Promise<boolean> | undefined;
  const holdOnboarding = () =>
    (asked ??= client
      .query<{ locked: boolean }>(TRY_ONBOARDING, [key])
      .then(({ rows }) => rows[0]?.locked === true));
  const owed = async (): Promise<Unlock[]> =>
    (await asked) ? [[UNLOCK_ONBOARDING, key]] : [];

  return { session: { holdOnboarding }, owed };
}

async function taken(client: PoolClient, key: string): Promise<boolean> {
  try {
    const { rows } = await client.query<{ locked: boolean }>(TRY_LOCK, [key]);

    return rows[0]?.locked === true;
  } catch (error) {
    client.release(error as Error);
    throw error;
  }
}

/** A connection whose unlock failed is closed rather than returned to the pool: ending the session is what releases its locks. */
async function unlocked(
  client: PoolClient,
  owed: () => Promise<Unlock[]>,
  own: Unlock,
): Promise<void> {
  try {
    for (const [sql, key] of [...(await owed()), own]) {
      await client.query(sql, [key]);
    }
    client.release();
  } catch {
    client.release(new Error("could not release the workflow lock"));
  }
}
