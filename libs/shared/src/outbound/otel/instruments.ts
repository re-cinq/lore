import { metrics, type Meter, type MeterProvider } from "@opentelemetry/api";
import { authInstruments } from "./auth-instruments.js";
import { floorInstruments } from "./floor-instruments.js";
import { traceInstruments } from "./trace-instruments.js";

type Instruments = ReturnType<typeof instrumentsOf>;

let cached: { provider: MeterProvider; instruments: Instruments } | null = null;

// Memoized per provider: the SDK hands back the same instrument for the same name, so a rebuild after a late registration costs one pass.
export function instruments(): Instruments {
  const provider = metrics.getMeterProvider();

  if (cached?.provider !== provider) {
    cached = {
      provider,
      instruments: instrumentsOf(provider.getMeter("lore")),
    };
  }

  return cached.instruments;
}

export function instrumentsOf(meter: Meter) {
  return {
    ...httpInstruments(meter),
    ...toolInstruments(meter),
    ...retrievalInstruments(meter),
    ...recordInstruments(meter),
    ...stationInstruments(meter),
    ...floorInstruments(meter),
    ...authInstruments(meter),
    ...llmInstruments(meter),
    ...billingInstruments(meter),
    ...coverageMirrorInstruments(meter),
    ...traceInstruments(meter),
  };
}

function httpInstruments(meter: Meter) {
  return {
    httpLatency: meter.createHistogram("lore.http.duration_ms", {
      description: "HTTP request duration in milliseconds",
      unit: "ms",
    }),
    httpRequests: meter.createCounter("lore.http.requests", {
      description: "Total HTTP requests",
    }),
  };
}

function toolInstruments(meter: Meter) {
  return {
    toolLatency: meter.createHistogram("lore.tool.duration_ms", {
      description: "MCP tool call duration in milliseconds",
      unit: "ms",
    }),
    toolCalls: meter.createCounter("lore.tool.calls", {
      description: "Total MCP tool calls",
    }),
    toolErrors: meter.createCounter("lore.tool.errors", {
      description: "MCP tool call errors",
    }),
  };
}

function retrievalInstruments(meter: Meter) {
  return {
    retrievalScore: meter.createHistogram("lore.retrieval.score", {
      description: "Top retrieval score per search call",
    }),
    retrievals: meter.createCounter("lore.retrieval.count", {
      description: "Total retrieval calls",
    }),
    gapCandidates: meter.createCounter("lore.retrieval.gap_candidates", {
      description: "Low-confidence retrievals (potential gaps)",
    }),
  };
}

function recordInstruments(meter: Meter) {
  return {
    tasksCreated: meter.createCounter("lore.tasks.created", {
      description: "Pipeline tasks created",
    }),
    episodesWritten: meter.createCounter("lore.episodes.written", {
      description: "Episodes written",
    }),
    contextAssemblies: meter.createCounter("lore.context.assembly", {
      description:
        "Context assemblies, by backend and outcome (ok, empty, error)",
    }),
    reworkAfterMerge: meter.createCounter("lore.rework_after_merge", {
      description:
        "Merged fix pull requests touching files of a change merged within 14 days, by repo; written by the weekly sweep",
    }),
  };
}

function stationInstruments(meter: Meter) {
  return {
    stationRuns: meter.createCounter("lore.station.runs", {
      description: "Service station runs, by station and outcome",
    }),
    stationLatency: meter.createHistogram("lore.station.duration_ms", {
      description: "Service station run duration in milliseconds",
      unit: "ms",
    }),
    busDeliveries: meter.createCounter("lore.bus.deliveries", {
      description: "Bus deliveries this process finished, by event and result",
    }),
    busQueueDepth: meter.createObservableGauge("lore.bus.queue_depth", {
      description: "Deliveries waiting for this process's subscriber",
    }),
  };
}

function llmInstruments(meter: Meter) {
  return {
    llmCalls: meter.createCounter("lore.llm.calls", {
      description:
        "Model calls Lore itself made, by provider, model and status",
    }),
    llmTokens: meter.createCounter("lore.llm.tokens", {
      description:
        "Tokens of Lore's own model calls, by provider, model and kind",
    }),
    llmCost: meter.createCounter("lore.llm.cost_usd", {
      description: "Computed cost of Lore's own model calls in USD",
      unit: "usd",
    }),
  };
}

function billingInstruments(meter: Meter) {
  return {
    billedCost: meter.createObservableGauge("lore.billed.cost_usd", {
      description:
        "Billed spend from the synced Anthropic and GCP invoices, today and month to date",
      unit: "usd",
    }),
  };
}

function coverageMirrorInstruments(meter: Meter) {
  return {
    coverageMirrorRetries: meter.createCounter(
      "lore.utopia.coverage_mirror_retries",
      {
        description:
          "Parts of test reports the Utopia mirror owes again after a failed send, by repo and reason",
      },
    ),
    ...coverageOwedInstruments(meter),
    ...docOrderInstruments(meter),
  };
}

/** The order of a document's pushes: set writes held back behind a later push, and pushes that went unordered. */
function docOrderInstruments(meter: Meter) {
  return {
    docSetsHeldBack: meter.createCounter("lore.utopia.doc_sets_held_back", {
      description:
        "Document set writes held back because a push that drew a later number wrote the set, by repo",
    }),
    pushOrderFallbacks: meter.createCounter(
      "lore.utopia.push_order_fallbacks",
      {
        description:
          "Document pushes that went unordered (no order key) because the shared sequence could not be read, by repo",
      },
    ),
  };
}

function coverageOwedInstruments(meter: Meter) {
  return {
    coverageOwedParts: meter.createObservableGauge(
      "lore.utopia.coverage_owed_parts",
      { description: "Parts of test reports the Utopia mirror owes, by repo" },
    ),
    coverageOldestOwed: meter.createObservableGauge(
      "lore.utopia.coverage_oldest_owed_seconds",
      {
        description:
          "Age of the oldest part of a test report the Utopia mirror owes, by repo",
        unit: "s",
      },
    ),
  };
}
