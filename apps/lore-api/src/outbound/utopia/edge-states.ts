// A repository's edge states (`settings.utopia.edge_relations`, specs/utopia-graph-mirror FR22.1) as the mirror's writes read them and a switch-over changes them, under one advisory lock per repository: each file's or document's edge write holds it shared while it runs and reads the states there, and a change takes it exclusive, so it waits for the writes running and the writes after it read the new states.

import type { Pool } from "pg";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  heldEdgeStatesOf,
  parseEdgeStates,
  writePhasesOf,
  type EdgePhases,
  type EdgeStates,
} from "@re-cinq/lore-shared/utopia/edge-phases.js";

type Queryable = Pick<Pool, "query">;

const LOCK_ARGS = "(hashtext($1), hashtext($2))";

/** The second half of the lock key: a leading `/`, which no file key of the coverage lock starts with. */
const EDGE_STATE_LOCK = "/edge-states";

/** The repository's edge-state lock, the same for every spelling of its name. */
export function edgeStateLockKey(repo: string): [string, string] {
  return [repo.toLowerCase(), EDGE_STATE_LOCK];
}

const STATES_SQL = `SELECT settings->'utopia'->'edge_relations' AS states
  FROM lore.repos WHERE lower(full_name) = lower($1)`;

/** The states stored for the repository, whatever case its name is given in; impossible ones read as all statements and are logged with its name, and so does a name two repositories hold apart only in case: its writes then run as every relation's are at `statements`. */
export async function storedEdgeStates(
  db: Queryable,
  repo: string,
): Promise<EdgeStates> {
  const { rows } = await db.query<{ states: unknown }>(STATES_SQL, [repo]);

  return heldEdgeStatesOf(rows, (problem) =>
    console.warn(
      `[utopia-edges] ${repo}: edge_relations read as all statements: ${problem}`,
    ),
  );
}

/** Runs a write section with the repository's edge-state lock held shared on the connection its write lock holds, from before its first edge write or delete until its edge and ledger writes are done, so no state changes while it runs; the section reads the write phases there. A section that throws leaves the lock to the connection, which its write lock destroys. */
export async function withEdgeStatesShared<Result>(
  db: Queryable,
  repo: string,
  write: (edgePhases: () => Promise<EdgePhases>) => Promise<Result>,
): Promise<Result> {
  const key = edgeStateLockKey(repo);

  await db.query(`SELECT pg_advisory_lock_shared${LOCK_ARGS}`, key);
  const result = await write(async () =>
    writePhasesOf(await storedEdgeStates(db, repo)),
  );

  await db.query(`SELECT pg_advisory_unlock_shared${LOCK_ARGS}`, key);

  return result;
}

/** A settings value that is no object, or a `utopia` block that is none (JSON null included), counts as `{}`; the other keys of an object stay. */
const CHANGE_SQL = `UPDATE lore.repos
  SET settings = jsonb_set(
    (CASE WHEN jsonb_typeof(settings) = 'object' THEN settings ELSE '{}'::jsonb END)
      || jsonb_build_object('utopia',
        CASE WHEN jsonb_typeof(settings->'utopia') = 'object'
          THEN settings->'utopia' ELSE '{}'::jsonb END),
    '{utopia,edge_relations}', $2::jsonb)
  WHERE full_name = $1`;

const NAMED_SQL =
  "SELECT full_name FROM lore.repos WHERE lower(full_name) = lower($1)";

/** Sets the repository's states to `states`, whole, once they are possible (FR22.1): it takes the edge-state lock exclusive, so it waits for every edge write running, and lets it go once they are written. Impossible states, a repository Lore does not hold, or a name two rows hold apart only in case throw and change nothing. */
export async function changeEdgeStates(
  pool: Pool,
  repo: string,
  states: EdgeStates,
): Promise<void> {
  const parsed = parseEdgeStates(states);

  enforceTrue(
    !("problem" in parsed),
    Error,
    `${repo}: ${"problem" in parsed ? parsed.problem : ""}`,
  );
  const client = await pool.connect();
  let failed = true;

  try {
    await changeHoldingLock(client, repo, states);
    failed = false;
  } finally {
    client.release(failed);
  }
}

async function changeHoldingLock(
  db: Queryable,
  repo: string,
  states: EdgeStates,
): Promise<void> {
  const key = edgeStateLockKey(repo);

  await db.query(`SELECT pg_advisory_lock${LOCK_ARGS}`, key);
  const { rows } = await db.query<{ full_name: string }>(NAMED_SQL, [repo]);

  enforceTrue(
    rows.length === 1,
    Error,
    rows.length === 0
      ? `${repo} is no repository Lore holds`
      : `${repo} names ${rows.length} repositories apart only in case; no state was changed`,
  );
  await db.query(CHANGE_SQL, [rows[0].full_name, JSON.stringify(states)]);
  await db.query(`SELECT pg_advisory_unlock${LOCK_ARGS}`, key);
}
