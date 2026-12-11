// What the traceability graph's reads record: resolved against the current meter provider on every record, as every instrument of metrics.ts is (ADR-050).

import { instruments } from "./instruments.js";

export type TraceReadOutcome = "ok" | "error";

/** One read the Utopia adapter was asked, answered or failed. */
export function recordTraceRead(read: string, outcome: TraceReadOutcome): void {
  instruments().traceReads.add(1, { backend: "utopia", read, outcome });
}

/** How one read compared under `both`: the two answers agree or differ, or Utopia gave none to compare. */
export type TraceComparisonOutcome =
  "same" | "different" | "utopia_failed" | "utopia_timeout" | "compare_failed";

export interface TraceComparison {
  read: string;
  /** The repo the read named, `*` for a read across every repo. */
  repo: string;
  outcome: TraceComparisonOutcome;
  /** The differences found; none unless the outcome is `different`. */
  differences: number;
}

/** One compared read, and its differences when the two stores' answers differ. */
export function recordTraceComparison(comparison: TraceComparison): void {
  const { read, repo, outcome, differences } = comparison;
  const { traceComparisons, traceDifferences } = instruments();

  traceComparisons.add(1, { repo, read, outcome });

  if (differences > 0) {
    traceDifferences.add(differences, { repo, read });
  }
}

/** The CI workflow whose post a probe followed. */
export type LagProbeTrigger = "lore-ingest" | "lore-tests";

/** `shown`: read through the graph; `expired`: given up; `skipped`: the repo's earlier probe still waits; `failed`: the probe could not be pushed. */
export type LagProbeResult = "shown" | "expired" | "skipped" | "failed";

export interface LagProbeRecord {
  repo: string;
  trigger: LagProbeTrigger;
  result: LagProbeResult;
  /** Seconds from the post to the read that showed the probe; recorded for `shown` only. */
  seconds?: number;
}

export function recordLagProbe(probe: LagProbeRecord): void {
  const { repo, trigger, result, seconds } = probe;
  const { graphReadProbes, graphReadLag } = instruments();

  graphReadProbes.add(1, { repo, trigger, result });

  if (result === "shown" && seconds !== undefined) {
    graphReadLag.record(seconds, { repo, trigger });
  }
}

export interface PendingProbeObservation {
  repo: string;
  trigger: LagProbeTrigger;
  seconds: number;
}

/** Observes each repo's waiting probe on every scrape, and zero for a repo and trigger whose probe waited at an earlier scrape and no longer does: the meter keeps a series at its last value until it is observed again, so a probe that was shown would read as waiting for good. A read that throws observes nothing for that scrape. */
export function observePendingLagProbes(
  read: () => Promise<PendingProbeObservation[]>,
): void {
  const seen = new Map<string, Omit<PendingProbeObservation, "seconds">>();

  instruments().graphReadPending.addCallback(async (result) => {
    const pending = await read().catch(() => null);

    for (const { seconds, ...probe } of pending
      ? withEnded(pending, seen)
      : []) {
      result.observe(seconds, probe);
    }
  });
}

/** The waiting probes, then a zero for every one of `seen` that waits no more. `seen` learns the waiting ones. */
function withEnded(
  pending: PendingProbeObservation[],
  seen: Map<string, Omit<PendingProbeObservation, "seconds">>,
): PendingProbeObservation[] {
  const waiting = new Set(pending.map(keyOf));

  for (const { repo, trigger } of pending) {
    seen.set(keyOf({ repo, trigger }), { repo, trigger });
  }
  const ended = [...seen]
    .filter(([key]) => !waiting.has(key))
    .map(([, probe]) => ({ ...probe, seconds: 0 }));

  return [...pending, ...ended];
}

function keyOf({ repo, trigger }: { repo: string; trigger: string }): string {
  return `${trigger} ${repo}`;
}
