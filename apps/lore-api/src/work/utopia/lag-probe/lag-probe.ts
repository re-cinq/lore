// How long after a CI post a probe marker pushed behind it shows in Utopia's graph reads (re-cinq/lore-security#2957): once a default-branch post of `lore-ingest.yml` or `lore-tests.yml` was mirrored without a failed push (a doc delta by the route, a test report by the coverage mirror worker once it pushed the report's last part), the repo's standing probe statement is pushed to its `test-coverage` source stating a new stamp, and a pass reads it back through the graph reads the trace adapter uses until the stamp shows. The time is a lower bound for the post's own items: Utopia runs jobs in parallel, by priority and then by when they are due, not in the order of a source's pushes, so the small marker can show before an item of the post that is still being extracted or waits for a retry. A repo has one probe at a time: a post that arrives while one waits starts none, so during a stall the one waiting probe measures it. A probe is kept before its push, and its push is held by one sender at a time under a lease, so a push a restart cut off is sent again by a later pass with the same stamp, and no late push of an old stamp lands while the row still names it.

import { errorMessage } from "@re-cinq/lore-shared";
import type {
  LagProbeRecord,
  LagProbeTrigger,
  PendingProbeObservation,
} from "@re-cinq/lore-shared/otel/trace-metrics.js";
import type { StatementItem } from "@re-cinq/lore-shared/utopia/statements.js";
import type { UtopiaGraphReads } from "@re-cinq/lore-shared/utopia/utopia-graph-reads.js";
import { standingProbeItem, standingProbeShown } from "@re-cinq/lore-shared";
import {
  probeStamp,
  type PendingProbe,
  type ProbeState,
} from "../../../outbound/utopia/lag-probes.js";

/** A probe no graph read showed for a day is given up and counted as expired. */
export const LAG_PROBE_EXPIRY_MS = 24 * 60 * 60 * 1000;

/** How long one sender holds a probe's push: well past a push's 30-second wait, so a later pass sends it again only once the first push can no longer land. */
export const LAG_PROBE_SEND_LEASE_MS = 5 * 60 * 1000;

export interface LagProbeSeams {
  store: {
    begin(
      probe: Pick<PendingProbe, "repo" | "stamp" | "postedAt" | "leaseUntil">,
    ): Promise<boolean>;
    pending(): Promise<PendingProbe[]>;
    swap(from: ProbeState, to: ProbeState): Promise<boolean>;
    end(probe: ProbeState): Promise<boolean>;
  };
  /** The knowledge base of the repo's `test-coverage` source; null while it has none, and then nothing is probed. */
  knowledgeBaseOf(repo: string): Promise<string | null>;
  push(repo: string, probeStatement: StatementItem): Promise<void>;
  reads: Pick<UtopiaGraphReads, "entitiesByName" | "entityDetail">;
  now(): number;
  record(probe: LagProbeRecord): void;
}

export interface ProbedPost {
  repo: string;
  trigger: LagProbeTrigger;
  /** When the post arrived, in ms since the epoch: the lag is counted from here. */
  postedAt: number;
}

/** Starts the repo's probe for a post unless one still waits; never throws, since a probe must not fail the ingest it follows. */
export async function startLagProbe(
  seams: LagProbeSeams,
  post: ProbedPost,
): Promise<void> {
  try {
    await probePost(seams, post);
  } catch (failure) {
    console.warn(
      `[utopia-lag-probe] ${post.repo}: not started: ${errorMessage(failure)}`,
    );
  }
}

async function probePost(
  seams: LagProbeSeams,
  { repo, trigger, postedAt }: ProbedPost,
): Promise<void> {
  if (!(await seams.knowledgeBaseOf(repo))) {
    return;
  }
  const held = heldFrom(seams, { repo, stamp: probeStamp(trigger, postedAt) });

  if (!(await seams.store.begin({ ...held, postedAt }))) {
    seams.record({ repo, trigger, result: "skipped" });

    return;
  }
  await firstPush(seams, held, trigger);
}

/** A first push that fails ends the probe and is counted as failed, once, by the caller that ended it: a poller may have seen a push that landed after all and ended the probe as shown. One that landed is noted as sent. */
async function firstPush(
  seams: LagProbeSeams,
  held: ProbeState,
  trigger: LagProbeTrigger,
): Promise<void> {
  try {
    await seams.push(held.repo, standingProbeItem(held.repo, held.stamp));
  } catch (failure) {
    if (await seams.store.end(held)) {
      seams.record({ repo: held.repo, trigger, result: "failed" });
    }
    throw failure;
  }
  await noteSent(seams, held);
}

/** The probe as not sent, its push held by this sender for {@link LAG_PROBE_SEND_LEASE_MS}. */
function heldFrom(
  seams: Pick<LagProbeSeams, "now">,
  { repo, stamp }: Pick<PendingProbe, "repo" | "stamp">,
): ProbeState {
  return {
    repo,
    stamp,
    sent: false,
    leaseUntil: seams.now() + LAG_PROBE_SEND_LEASE_MS,
  };
}

/** Notes that the held push landed, and answers the state the row holds now as far as this caller knows. A note that fails leaves the probe waiting as not sent: its measurement stands, and once the lease ran out a pass pushes the same stamp again, which shows as the same value. */
async function noteSent(
  seams: LagProbeSeams,
  held: ProbeState,
): Promise<ProbeState> {
  const sent = { ...held, sent: true, leaseUntil: 0 };

  try {
    return (await seams.store.swap(held, sent)) ? sent : held;
  } catch (failure) {
    console.warn(
      `[utopia-lag-probe] ${held.repo}: pushed, but not noted as sent: ${errorMessage(failure)}`,
    );

    return held;
  }
}

/** What a pass saw of a probe: whether a graph read showed it, the state its row held as this pass left it, and whether no other sender is still pushing it, so the pass may free the repo's slot: a slot freed under a live push would let the next post's probe be overwritten by that push's late stamp. */
interface Seen {
  shown: boolean;
  state: ProbeState;
  free: boolean;
}

/** How many waiting probes a pass reads at once, so one slow read holds back only the few beside it. */
export const LAG_PROBE_READS_AT_ONCE = 4;

/** Reads every waiting probe back once, {@link LAG_PROBE_READS_AT_ONCE} at a time, pushing first one whose push never landed, that no sender holds and that has not expired: one a graph read shows is ended and its lag recorded once no other sender holds its push, one older than {@link LAG_PROBE_EXPIRY_MS} that no sender holds is given up even when its send or read fails, and one whose send or read failed before that waits for the next pass. */
export async function lagProbePass(seams: LagProbeSeams): Promise<void> {
  const pending = await seams.store.pending();

  for (let at = 0; at < pending.length; at += LAG_PROBE_READS_AT_ONCE) {
    const batch = pending.slice(at, at + LAG_PROBE_READS_AT_ONCE);

    await Promise.all(batch.map((probe) => settleQuietly(seams, probe)));
  }
}

async function settleQuietly(
  seams: LagProbeSeams,
  probe: PendingProbe,
): Promise<void> {
  try {
    await settleProbe(seams, probe);
  } catch (failure) {
    console.warn(
      `[utopia-lag-probe] ${probe.repo}: not read: ${errorMessage(failure)}`,
    );
  }
}

/** The lag runs to when the read that showed the probe answered, so a slow read or a push sent again counts in it. */
async function settleProbe(
  seams: LagProbeSeams,
  probe: PendingProbe,
): Promise<void> {
  const { repo, trigger } = probe;
  const { shown, state, free } = await sentAndShown(seams, probe).catch(
    unseenOnceExpired(seams, probe),
  );
  const waited = seams.now() - probe.postedAt;

  if (shown ? !free : !expired(seams, probe)) {
    return;
  }

  if (await seams.store.end(state)) {
    seams.record(
      shown
        ? { repo, trigger, result: "shown", seconds: waited / 1000 }
        : { repo, trigger, result: "expired" },
    );
  }
}

/** Past its day, with no sender holding its push. */
function expired(seams: Pick<LagProbeSeams, "now">, probe: PendingProbe) {
  const now = seams.now();

  return now - probe.postedAt > LAG_PROBE_EXPIRY_MS && probe.leaseUntil <= now;
}

/** A failed send or read waits for the next pass, unless the probe has expired: then it reads as not shown, so the probe is given up. */
function unseenOnceExpired(
  seams: Pick<LagProbeSeams, "now">,
  probe: PendingProbe,
): (failure: unknown) => Seen {
  return (failure) => {
    if (!expired(seams, probe)) {
      throw failure;
    }

    return { shown: false, state: stateOf(probe), free: true };
  };
}

/** A probe never noted as sent whose hold ran out is pushed again, unless it has expired: an expired one is only read, so a push Utopia keeps refusing ends after a day instead of taking a new hold on every pass. The pass that pushed it again is that probe's sender and may free the slot; a probe another sender holds may not be freed until its hold ran out or the sender noted it sent. */
async function sentAndShown(
  seams: LagProbeSeams,
  probe: PendingProbe,
): Promise<Seen> {
  const unheld = probe.sent || probe.leaseUntil <= seams.now();
  const resend = !probe.sent && unheld && !expired(seams, probe);
  const state = resend ? await pushAgain(seams, probe) : stateOf(probe);

  return { shown: await shownInGraph(seams, probe), state, free: unheld };
}

/** Takes the push of a probe that was never noted as sent, unless another sender took it first, and pushes the same stamp again; answers the state the row holds as far as this caller knows. A push that fails after the take leaves the row held, so an expiry this pass decides on the state it read ends nothing. */
async function pushAgain(
  seams: LagProbeSeams,
  probe: PendingProbe,
): Promise<ProbeState> {
  const held = heldFrom(seams, probe);

  if (!(await seams.store.swap(stateOf(probe), held))) {
    return stateOf(probe);
  }
  await seams.push(probe.repo, standingProbeItem(probe.repo, probe.stamp));

  return noteSent(seams, held);
}

async function shownInGraph(
  seams: LagProbeSeams,
  probe: PendingProbe,
): Promise<boolean> {
  const kbId = await seams.knowledgeBaseOf(probe.repo);

  return kbId ? standingProbeShown(seams.reads, kbId, probe) : false;
}

/** Each waiting probe's age, as the pending gauge observes it. */
export async function pendingLagProbes(
  seams: Pick<LagProbeSeams, "store" | "now">,
): Promise<PendingProbeObservation[]> {
  const pending = await seams.store.pending();

  return pending.map(({ repo, trigger, postedAt }) => ({
    repo,
    trigger,
    seconds: Math.max(0, (seams.now() - postedAt) / 1000),
  }));
}

/** The part of a waiting probe its row's state holds. */
function stateOf({ repo, stamp, sent, leaseUntil }: PendingProbe): ProbeState {
  return { repo, stamp, sent, leaseUntil };
}
