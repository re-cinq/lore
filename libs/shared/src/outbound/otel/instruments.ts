import type { Meter } from "@opentelemetry/api";
import { authInstruments } from "./auth-instruments.js";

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

function floorInstruments(meter: Meter) {
  return {
    floorStarts: meter.createCounter("lore.floor.starts", {
      description:
        "Runs Lore started on the floor, by line and whether it joined one already open",
    }),
    webhookEvents: meter.createCounter("lore.webhook.events", {
      description:
        "GitHub deliveries captured onto the bus, by the event they became",
    }),
    loopTickets: meter.createCounter("lore.loop.tickets", {
      description:
        "Implementation loop tickets settled, by repository and result (merged, closed_done, parked, deferred, requeued)",
    }),
    utopiaMirrorFailures: meter.createCounter("lore.utopia.mirror_failures", {
      description:
        "Spec and ADR ingests whose mirror into Utopia failed, by repo; the ingest itself still landed",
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
