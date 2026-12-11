// The instruments of the traceability graph's reads: what the Utopia adapter answered or failed, what the comparison under `LORE_TRACE_BACKEND=both` found, and the observed latency of a probe marker pushed behind a CI post, read through the graph reads; no bound for the post's own items (re-cinq/lore-security#2957).

import type { Meter } from "@opentelemetry/api";

/** From five seconds, a push Utopia applies at once, to a day, where a probe is given up. */
export const GRAPH_READ_LAG_BUCKETS = [
  5, 15, 30, 60, 120, 300, 600, 1800, 3600, 7200, 14400, 43200, 86400,
];

export function traceInstruments(meter: Meter) {
  return {
    ...traceReadInstruments(meter),
    ...graphReadLagInstruments(meter),
  };
}

function traceReadInstruments(meter: Meter) {
  return {
    traceReads: meter.createCounter("lore.trace.reads", {
      description:
        "Trace reads the Utopia adapter was asked, by read and outcome (ok, error)",
    }),
    traceComparisons: meter.createCounter("lore.trace.comparisons", {
      description:
        "Trace reads compared between Dgraph and Utopia under both, by repo, read and outcome (same, different, utopia_failed, utopia_timeout, compare_failed)",
    }),
    traceDifferences: meter.createCounter("lore.trace.differences", {
      description:
        "Differences between Dgraph's and Utopia's answers to compared trace reads, by repo and read",
    }),
  };
}

function graphReadLagInstruments(meter: Meter) {
  return {
    graphReadLag: meter.createHistogram("lore.utopia.marker_read_lag_seconds", {
      description:
        "Seconds from a CI post to the 15-second poll that read its probe marker through Utopia's graph reads, by repo and trigger; the observed marker latency, no bound for the post's own items",
      advice: { explicitBucketBoundaries: GRAPH_READ_LAG_BUCKETS },
    }),
    graphReadProbes: meter.createCounter("lore.utopia.marker_probes", {
      description:
        "Probe markers, by repo, trigger and result (shown, expired, skipped, failed)",
    }),
    graphReadPending: meter.createObservableGauge(
      "lore.utopia.marker_pending_seconds",
      {
        description:
          "Age of the probe marker a repo still waits to read through Utopia's graph reads, by repo and trigger; zero once it was read",
      },
    ),
  };
}
