// The probe marker of a `lore-tests.yml` post (re-cinq/lore-security#2957), started by the coverage mirror worker: the route only keeps a test report as owed, and the worker pushes its items later, part by part.

import type { Pool } from "pg";
import { errorMessage } from "@re-cinq/lore-shared";
import type { OwedPart } from "../../../outbound/utopia/coverage-mirror-parts.js";
import { coverageLedger } from "../../../outbound/utopia/coverage-baseline.js";
import {
  owedSweepGeneration,
  pendingTestTombstonePaths,
} from "../../../outbound/utopia/pushed-items.js";
import { reportRunCommitOf } from "../test-coverage/mirror-coverage.js";
import { probeLagAfterPost } from "./lag-probe-deps.js";
import type { ProbedPost } from "./lag-probe.js";

type PartOf = Pick<OwedPart, "repo" | "delta" | "arrivedAt">;

/** Read once the mirror returned: true when a tombstone of the part was kept as owed rather than landed. */
type TombstonesHeld = () => Promise<boolean>;

export interface PartProbeOptions {
  env?: NodeJS.ProcessEnv;
  probe?: (post: ProbedPost) => Promise<void>;
  /** Whether the report's ledger lets the part push; read from the database unless a test gives it. */
  mayPush?: (pool: Pool, part: PartOf) => Promise<boolean>;
  /** Called before the mirror, so it can note what was owed then; read from the database unless a test gives it. */
  tombstonesHeld?: (pool: Pool, part: PartOf) => Promise<TombstonesHeld>;
}

/** Mirrors the part, then, for a report's last part that its ledger let push, whose mirror threw nothing and none of whose tombstones was kept as owed, starts the probe, timed from when CI's post of that part reached lore-api. A part the ledger holds back, and a tombstone Utopia refused, return from the mirror without a failure, so both are read around the mirror; how the worker sends the part again is unchanged. An earlier part, a part with no report and a mirror that threw start none. Where the probe is off nothing is read. */
export async function mirrorThenProbe(
  pool: Pool | null,
  part: PartOf,
  mirror: () => Promise<void>,
  options: PartProbeOptions = {},
): Promise<void> {
  const seams = withDefaults(options);
  const held = await heldAfterMirror(pool, part, seams);

  await mirror();

  if (held && (await orNull(part, held)) === false) {
    void seams.probe(postOf(part));
  }
}

function withDefaults({
  env = process.env,
  probe = probeLagAfterPost,
  mayPush = ledgerLetsPush,
  tombstonesHeld = tombstonesHeldOf,
}: PartProbeOptions): Required<PartProbeOptions> {
  return { env, probe, mayPush, tombstonesHeld };
}

/** Null when the part starts no probe; else the read that says, after the mirror, whether a tombstone was held. */
async function heldAfterMirror(
  pool: Pool | null,
  part: PartOf,
  seams: Required<PartProbeOptions>,
): Promise<TombstonesHeld | null> {
  if (!pool || !probedWhere(seams.env, part)) {
    return null;
  }
  const pushes = await orNull(part, () => seams.mayPush(pool, part));

  return pushes ? orNull(part, () => seams.tombstonesHeld(pool, part)) : null;
}

function probedWhere(env: NodeJS.ProcessEnv, part: PartOf): boolean {
  return env.LORE_UTOPIA_LAG_PROBE === "true" && probedPart(part);
}

function probedPart({ delta }: PartOf): boolean {
  return delta.report !== undefined && (delta.seq ?? 1) >= (delta.total ?? 1);
}

function postOf({ repo, delta, arrivedAt }: PartOf): ProbedPost {
  return {
    repo,
    trigger: "lore-tests",
    postedAt: delta.receivedAt ?? arrivedAt,
  };
}

/** A read that fails starts no probe and never stops the mirror: it answers null. */
async function orNull<T>(
  { repo }: PartOf,
  read: () => Promise<T>,
): Promise<T | null> {
  try {
    return await read();
  } catch (failure) {
    console.warn(
      `[utopia-lag-probe] ${repo}: not started, the mirror's state was not read: ${errorMessage(failure)}`,
    );

    return null;
  }
}

function ledgerLetsPush(pool: Pool, { repo, delta }: PartOf): Promise<boolean> {
  const commit = reportRunCommitOf(delta.report) ?? delta.commit;

  return coverageLedger(pool, repo, commit, {
    upload: delta.upload || undefined,
  }).mayPush(delta.seq ?? 1);
}

/** A refused tombstone of a test file the part deleted waits as owed under its path, and a sweep that failed after the tombstones records a new owed generation: either means the part's deletions are not what the graph shows yet. */
async function tombstonesHeldOf(
  pool: Pool,
  { repo, delta }: PartOf,
): Promise<TombstonesHeld> {
  const sweepBefore = await owedSweepGeneration(pool, repo);
  const named = new Set([...(delta.deleted ?? []), ...(delta.guarded ?? [])]);

  return async () => {
    const pending = await pendingTestTombstonePaths(pool, repo);
    const sweep = await owedSweepGeneration(pool, repo);

    return (
      pending.some((path) => named.has(path)) ||
      (sweep !== null && sweep !== sweepBefore)
    );
  };
}
