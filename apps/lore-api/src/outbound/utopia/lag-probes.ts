// The probe marker a repo still waits for (re-cinq/lore-security#2957), kept as one row of `pipeline.ingest_state` under its own kind from before its push until a graph read showed it, so a restart of lore-api loses no probe and two replicas never measure the same one twice. The row's key is the repo's name lower-cased, so the primary key itself lets one probe wait per repo however a post spells the name; its `commit_sha` holds the probe's state as JSON: the repo as the post named it, the stamp, whether the push landed, and until when one sender holds the push. Every change of the state is a compare-and-set on the state the caller read.

import type { Pool } from "pg";
import type { LagProbeTrigger } from "@re-cinq/lore-shared/otel/trace-metrics.js";

export const LAG_PROBE_KIND = "utopia-lag-probe";

export interface PendingProbe {
  /** The repo as the post named it. */
  repo: string;
  /** The value the probe marker states: `<trigger>@<ISO time of the post>`. */
  stamp: string;
  trigger: LagProbeTrigger;
  /** When CI's post arrived, in ms since the epoch. */
  postedAt: number;
  /** False until the push of the probe marker landed. */
  sent: boolean;
  /** Until when, in ms since the epoch, one sender holds the push; 0 when none does. */
  leaseUntil: number;
}

/** The part of a probe its row's state holds. */
export type ProbeState = Pick<
  PendingProbe,
  "repo" | "stamp" | "sent" | "leaseUntil"
>;

export function probeStamp(trigger: LagProbeTrigger, postedAt: number): string {
  return `${trigger}@${new Date(postedAt).toISOString()}`;
}

/** The row's state, its keys always in one order, so the text a caller read compares equal to the text written from it. */
export function stateText({
  repo,
  stamp,
  sent,
  leaseUntil,
}: ProbeState): string {
  return JSON.stringify({ repo, stamp, sent, leaseUntil });
}

const BEGIN_SQL = `INSERT INTO pipeline.ingest_state (repo, kind, commit_sha, updated_at)
  VALUES (lower($1), $2, $3, to_timestamp($4::float8 / 1000))
  ON CONFLICT (repo, kind) DO NOTHING
  RETURNING repo`;

const PENDING_SQL = `SELECT commit_sha AS state,
    (extract(epoch FROM updated_at) * 1000)::float8 AS "postedAt"
  FROM pipeline.ingest_state WHERE kind = $1 ORDER BY updated_at`;

const SWAP_SQL = `UPDATE pipeline.ingest_state SET commit_sha = $4
  WHERE repo = lower($1) AND kind = $2 AND commit_sha = $3
  RETURNING repo`;

const END_SQL = `DELETE FROM pipeline.ingest_state
  WHERE repo = lower($1) AND kind = $2 AND commit_sha = $3
  RETURNING repo`;

/** Kept as not sent yet, its push held by the caller until `leaseUntil`; false when the repo's earlier probe still waits: a repo has one probe at a time, the oldest, which is the one a stalled queue holds longest. */
export async function beginProbe(
  pool: Pool,
  probe: Pick<PendingProbe, "repo" | "stamp" | "postedAt" | "leaseUntil">,
): Promise<boolean> {
  const { rowCount } = await pool.query(BEGIN_SQL, [
    probe.repo,
    LAG_PROBE_KIND,
    stateText({ ...probe, sent: false }),
    probe.postedAt,
  ]);

  return rowCount === 1;
}

/** Every waiting probe, the oldest first. */
export async function pendingProbes(pool: Pool): Promise<PendingProbe[]> {
  const { rows } = await pool.query<{ state: string; postedAt: number }>(
    PENDING_SQL,
    [LAG_PROBE_KIND],
  );

  return rows.map(pendingOf);
}

function pendingOf({
  state,
  postedAt,
}: {
  state: string;
  postedAt: number;
}): PendingProbe {
  const read = JSON.parse(state) as ProbeState;

  return { ...read, postedAt, trigger: triggerOf(read.stamp) };
}

function triggerOf(stamp: string): LagProbeTrigger {
  return stamp.startsWith("lore-tests@") ? "lore-tests" : "lore-ingest";
}

/** Sets the probe's state from `from`, as the caller read it, to `to`; false when the state changed since, so the caller holds nothing. */
export async function swapProbe(
  pool: Pool,
  from: ProbeState,
  to: ProbeState,
): Promise<boolean> {
  const { rowCount } = await pool.query(SWAP_SQL, [
    from.repo,
    LAG_PROBE_KIND,
    stateText(from),
    stateText(to),
  ]);

  return rowCount === 1;
}

/** Ends the probe only while its row still holds the state the caller read, so a caller that read a hold another sender has renewed since ends nothing. True for the one caller that ended the probe, so it is recorded once however many replicas saw it shown. */
export async function endProbe(
  pool: Pool,
  probe: ProbeState,
): Promise<boolean> {
  const { rowCount } = await pool.query(END_SQL, [
    probe.repo,
    LAG_PROBE_KIND,
    stateText(probe),
  ]);

  return rowCount === 1;
}
