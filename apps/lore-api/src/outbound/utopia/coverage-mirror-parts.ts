// The parts of default-branch test reports the Utopia mirror still owes, kept in `pipeline.coverage_mirror_parts` from the moment CI sends them until a worker mirrored or gave them up, so neither a restart of lore-api nor an outage of Utopia loses one.

import type { Pool } from "pg";

/** The part of a default-branch test-report delta the Utopia mirror reads. */
export interface OwedDelta {
  commit: string;
  report?: unknown;
  deleted?: string[];
  /** The deleted paths the ledger prune found, each tombstoned on its own once the default branch's head lacks it. */
  guarded?: string[];
  /** Every path the repository holds at the commit, kept with the last part of a full report at the default branch's head: the worker tombstones, each guarded by the head, the test files Lore's ledger holds when it mirrors the part that this tree leaves out. */
  tree?: string[];
  /** The part of a report too large for one request; absent = 1 of 1. */
  seq?: number;
  total?: number;
  /** The upload CI sent the part in, the same for every chunk and retry of it; absent from a runner that predates it. */
  upload?: string;
}

/** A part a worker holds the lease of. */
export interface OwedPart {
  id: string;
  repo: string;
  delta: OwedDelta;
  /** When CI sent it, in ms since the epoch. */
  arrivedAt: number;
  /** How many times a worker took it, this time included. */
  attempts: number;
  lease: string;
}

/** How long a repo has waited for its mirror: the parts it owes and the age of the oldest. */
export interface OwedByRepo {
  repo: string;
  parts: number;
  oldestSeconds: number;
}

const OWE_SQL = `INSERT INTO pipeline.coverage_mirror_parts
    (repo, commit_sha, upload_id, seq, total, delta)
  VALUES ($1, $2, $3, $4, $5, $6::jsonb)
  ON CONFLICT DO NOTHING`;

/** Keeps one part, unless CI sent it before and it is still owed, with the upload CI sent it in. The insert names no conflict target, so it holds under each unique index the table has: per upload, and per commit, which still decides until a later migration drops it. */
export async function oweReportPart(
  pool: Pool,
  repo: string,
  delta: OwedDelta,
): Promise<void> {
  await pool.query(OWE_SQL, [
    repo,
    delta.commit,
    delta.upload ?? "",
    delta.seq ?? 1,
    delta.total ?? 1,
    JSON.stringify(delta),
  ]);
}

/** Only the head part of each repo can be taken: the first part in its report's order, of the report CI began sending first. A report CI sends again joins the parts of it still owed, so its part 1 comes before them whenever it arrives. The head is taken only once it is due, no live lease holds it, and no other part of the repo is being sent, so a repo's parts are mirrored one at a time, whichever pod takes them. Due and lease are read on the locked row itself, so a pod that took the part a moment earlier is seen. */
const CLAIM_SQL = `WITH placed AS (
    SELECT id, lower(repo) AS repo_key, seq,
      min(id) OVER (PARTITION BY lower(repo), commit_sha, total) AS report_at
    FROM pipeline.coverage_mirror_parts
  ), head AS (
    SELECT DISTINCT ON (repo_key) id, repo_key
    FROM placed
    ORDER BY repo_key, report_at, seq, id
  ), due AS (
    SELECT part.id FROM pipeline.coverage_mirror_parts part
    JOIN head ON head.id = part.id
    WHERE part.next_attempt_at <= now()
      AND (part.leased_until IS NULL OR part.leased_until < now())
      AND NOT EXISTS (
        SELECT 1 FROM pipeline.coverage_mirror_parts busy
        WHERE lower(busy.repo) = head.repo_key AND busy.id <> part.id
          AND busy.leased_until >= now()
      )
    ORDER BY part.next_attempt_at, part.id
    LIMIT 1
    FOR UPDATE OF part SKIP LOCKED
  )
  UPDATE pipeline.coverage_mirror_parts part
  SET lease_owner = $1, attempts = part.attempts + 1,
      leased_until = now() + make_interval(secs => $2)
  FROM due WHERE part.id = due.id
    AND (part.leased_until IS NULL OR part.leased_until < now())
  RETURNING part.id::text AS id, part.repo, part.delta, part.attempts,
    (extract(epoch FROM part.arrived_at) * 1000)::float8 AS arrived_ms`;

interface ClaimedRow {
  id: string;
  repo: string;
  delta: OwedDelta;
  attempts: number;
  arrived_ms: number;
}

/** Takes the next due part under `lease` for `leaseSeconds`; null when none is due. */
export async function claimOwedPart(
  pool: Pool,
  lease: string,
  leaseSeconds: number,
): Promise<OwedPart | null> {
  const { rows } = await pool.query<ClaimedRow>(CLAIM_SQL, [
    lease,
    leaseSeconds,
  ]);
  const row = rows.at(0);

  return row ? owedPartOf(row, lease) : null;
}

function owedPartOf(row: ClaimedRow, lease: string): OwedPart {
  return {
    id: row.id,
    repo: row.repo,
    delta: row.delta,
    attempts: row.attempts,
    arrivedAt: row.arrived_ms,
    lease,
  };
}

const RENEW_SQL = `UPDATE pipeline.coverage_mirror_parts
  SET leased_until = now() + make_interval(secs => $3)
  WHERE id = $1::bigint AND lease_owner = $2 AND leased_until >= now()`;

/** Keeps the lease of a part still being mirrored; false when no row was renewed, as the lease ran out, another worker holds the part or it is owed no more. A lease that ran out is not taken back: another worker may already be sending another part of the repo. */
export async function renewLease(
  pool: Pool,
  part: OwedPart,
  leaseSeconds: number,
): Promise<boolean> {
  const { rowCount } = await pool.query(RENEW_SQL, [
    part.id,
    part.lease,
    leaseSeconds,
  ]);

  return rowCount === 1;
}

const DONE_SQL = `DELETE FROM pipeline.coverage_mirror_parts
  WHERE id = $1::bigint AND lease_owner = $2`;

/** The part is mirrored, or given up: it is owed no more. A worker whose lease another one took meanwhile deletes nothing. */
export async function partDone(pool: Pool, part: OwedPart): Promise<void> {
  await pool.query(DONE_SQL, [part.id, part.lease]);
}

const AGAIN_SQL = `UPDATE pipeline.coverage_mirror_parts
  SET next_attempt_at = now() + make_interval(secs => $3),
      lease_owner = NULL, leased_until = NULL, last_error = $4
  WHERE id = $1::bigint AND lease_owner = $2`;

/** The part failed for a reason that passes: it stays owed, first in its repo's line, and is taken again in `waitSeconds`. */
export async function partOwedAgain(
  pool: Pool,
  part: OwedPart,
  { waitSeconds, error }: { waitSeconds: number; error: string },
): Promise<void> {
  await pool.query(AGAIN_SQL, [part.id, part.lease, waitSeconds, error]);
}

const OWED_SQL = `SELECT lower(repo) AS repo, count(*)::int AS parts,
    extract(epoch FROM now() - min(arrived_at))::float8 AS oldest_seconds
  FROM pipeline.coverage_mirror_parts
  GROUP BY lower(repo)`;

/** Every repo that owes parts, for the metrics. */
export async function owedByRepo(pool: Pool): Promise<OwedByRepo[]> {
  const { rows } = await pool.query<{
    repo: string;
    parts: number;
    oldest_seconds: number;
  }>(OWED_SQL);

  return rows.map((row) => ({
    repo: row.repo,
    parts: row.parts,
    oldestSeconds: row.oldest_seconds,
  }));
}

const OWES_SQL = `SELECT 1 FROM pipeline.coverage_mirror_parts
  WHERE lower(repo) = lower($1) LIMIT 1`;

/** Whether the repo still owes a part. */
export async function owesParts(pool: Pool, repo: string): Promise<boolean> {
  const { rows } = await pool.query(OWES_SQL, [repo]);

  return rows.length > 0;
}
