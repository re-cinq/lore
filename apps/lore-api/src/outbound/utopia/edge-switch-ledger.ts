// What a repository's switch-over keeps and reads in the push ledger (lore.utopia_pushed_items): its progress under `/edge-switch`, a key no repository path takes, and the edge sets the ledger holds, landed (`/edge-sets:<key>`) or still to write or delete (`/edge-sets-open:<key>`). The test files it waits for are in edge-switch-files.ts.

import type { Pool } from "pg";
import { z } from "zod";
import type { EdgeStates } from "@re-cinq/lore-shared/utopia/edge-phases.js";

type Queryable = Pick<Pool, "query">;

/** A phrase signature the switch-over unbound, with what it was bound as, so the way back binds it the same. */
const UnboundPhraseSchema = z.object({
  id: z.string(),
  phrase: z.string(),
  direction: z.string().nullable(),
  marks: z.string().nullable(),
});

export type UnboundPhrase = z.infer<typeof UnboundPhraseSchema>;

const SwitchProgressSchema = z.object({
  /** When the states last changed, by the database's clock, while the change held the edge-state lock; null before the first change. */
  changedAt: z.string().nullable(),
  /** When, after the last change, no part of a test report was owed to the mirror for the first time, by the database's clock: a test file written after it was written by a report part that began under the changed states. Null until then. */
  quietAt: z.string().nullable().default(null),
  /** Which pushes of the repository the last change still waits for. */
  owed: z.object({ coverage: z.boolean(), docs: z.boolean() }),
  unbound: z.record(z.string(), z.array(UnboundPhraseSchema)),
});

/** What the switch-over keeps between calls. */
export type SwitchProgress = Omit<
  z.infer<typeof SwitchProgressSchema>,
  "unbound"
> & { unbound: Partial<Record<keyof EdgeStates, UnboundPhrase[]>> };

export const NO_PROGRESS: SwitchProgress = {
  changedAt: null,
  quietAt: null,
  owed: { coverage: false, docs: false },
  unbound: {},
};

const BASE_SQL = `SELECT r.settings->'utopia'->>'kb_id' AS kb_id
  FROM lore.repos r
  WHERE lower(r.full_name) = lower($1) AND EXISTS (
    SELECT 1 FROM lore.utopia_kind_sources s
    WHERE lower(s.repo) = lower(r.full_name) AND s.kind = 'test-coverage'
      AND s.kb_id = r.settings->'utopia'->>'kb_id')
    AND NOT EXISTS (
      SELECT 1 FROM lore.utopia_kind_sources o
      WHERE o.kb_id = r.settings->'utopia'->>'kb_id'
        AND lower(o.repo) <> lower(r.full_name))`;

/** The knowledge base the repository's stored settings name, read as stored: nothing is set up or upgraded for the question. It counts only when the repository's `test-coverage` source, which a setup registers and no settings call can change, is of that base: the settings alone could name a base of another repository. It counts only when no other repository has a source in it either: the switch-over unbinds phrases for the whole base, so in a base two repositories share it would take the other's facts along. None otherwise, and for a name two repositories hold apart only in case. */
export async function storedBaseOf(
  db: Queryable,
  repo: string,
): Promise<string | null> {
  const { rows } = await db.query<{ kb_id: string | null }>(BASE_SQL, [repo]);

  return rows.length === 1 ? rows[0].kb_id || null : null;
}

const PROGRESS_KEY = "/edge-switch";

const READ_SQL = `SELECT external_ids FROM lore.utopia_pushed_items
  WHERE lower(repo) = lower($1) AND path = $2`;

/** The repository's recorded progress; none recorded reads as no change made yet. */
export async function switchProgress(
  db: Queryable,
  repo: string,
): Promise<SwitchProgress> {
  const { rows } = await db.query<{ external_ids: string[] }>(READ_SQL, [
    repo,
    PROGRESS_KEY,
  ]);
  const stored = (rows.at(0)?.external_ids ?? []).at(0);

  return stored === undefined
    ? NO_PROGRESS
    : SwitchProgressSchema.parse(JSON.parse(stored));
}

const SAVE_SQL = `INSERT INTO lore.utopia_pushed_items (repo, path, external_ids)
  VALUES ($1, $2, ARRAY[$3::jsonb::text])
  ON CONFLICT ((lower(repo)), path) DO UPDATE
    SET external_ids = EXCLUDED.external_ids, updated_at = now()`;

export async function saveSwitchProgress(
  db: Queryable,
  repo: string,
  progress: SwitchProgress,
): Promise<void> {
  await db.query(SAVE_SQL, [repo, PROGRESS_KEY, JSON.stringify(progress)]);
}

const TIME = `to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** The time is read from the clock while the statement runs, not when its transaction began: every write that ended before the change's lock was taken is older, every write after it newer. */
const STAMP_SQL = `INSERT INTO lore.utopia_pushed_items (repo, path, external_ids)
  VALUES ($1, $2, ARRAY[($3::jsonb || jsonb_build_object('changedAt',
    ${TIME}))::text])
  ON CONFLICT ((lower(repo)), path) DO UPDATE
    SET external_ids = EXCLUDED.external_ids, updated_at = now()`;

/** Records the progress stamped with the time of the change; run on the connection that holds the edge-state lock exclusive, in the transaction that writes the states. */
export async function stampSwitchProgress(
  db: Queryable,
  repo: string,
  progress: Omit<SwitchProgress, "changedAt">,
): Promise<void> {
  await db.query(STAMP_SQL, [repo, PROGRESS_KEY, JSON.stringify(progress)]);
}

const QUIET_SQL = `UPDATE lore.utopia_pushed_items
  SET external_ids = ARRAY[(external_ids[1]::jsonb || jsonb_build_object('quietAt', ${TIME}))::text],
      updated_at = now()
  WHERE lower(repo) = lower($1) AND path = $2 AND cardinality(external_ids) = 1`;

/** Stamps the progress with the time no report part was owed, read from the database's clock like the time of the change. */
export async function markSwitchQuiet(
  db: Queryable,
  repo: string,
): Promise<void> {
  await db.query(QUIET_SQL, [repo, PROGRESS_KEY]);
}

const OPEN_SETS_SQL = `SELECT coalesce(sum(cardinality(external_ids)), 0)::int AS open
  FROM lore.utopia_pushed_items
  WHERE lower(repo) = lower($1) AND starts_with(path, '/edge-sets-open:')`;

/** The edge sets of the repository whose write or delete has not landed. */
export async function openSetCount(
  db: Queryable,
  repo: string,
): Promise<number> {
  const { rows } = await db.query<{ open: number }>(OPEN_SETS_SQL, [repo]);

  return rows[0].open;
}

const SET_OWNERS_SQL = `SELECT key FROM (
    SELECT DISTINCT substr(path, position(':' IN path) + 1) AS key
    FROM lore.utopia_pushed_items
    WHERE lower(repo) = lower($1) AND cardinality(external_ids) > 0
      AND (starts_with(path, '/edge-sets:') OR starts_with(path, '/edge-sets-open:'))
  ) AS owners ORDER BY key COLLATE "C"`;

/** The ledger key (`test:<path>`, `doc:<path>`) of every file or document the ledger holds a set for, landed or open. */
export async function setOwners(
  db: Queryable,
  repo: string,
): Promise<string[]> {
  const { rows } = await db.query<{ key: string }>(SET_OWNERS_SQL, [repo]);

  return rows.map((row) => row.key);
}
