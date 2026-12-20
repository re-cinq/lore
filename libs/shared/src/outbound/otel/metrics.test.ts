import { describe, expect, it } from "vitest";
import { metrics } from "@opentelemetry/api";
import {
  InMemoryMetricExporter,
  AggregationTemporality,
  MeterProvider,
  PeriodicExportingMetricReader,
  type DataPoint,
  type ResourceMetrics,
} from "@opentelemetry/sdk-metrics";
import {
  recordBusDelivery,
  recordFloorStart,
  recordLlmCall,
  recordLoopTicket,
  recordReworkAfterMerge,
  recordStationRun,
  recordTicketLeadTime,
  recordToolCall,
  recordUtopiaMirrorFailure,
  recordCoverageMirrorRetry,
  recordPushOrderFallback,
  recordDocSetHeldBack,
  observeCoverageOwed,
  recordContextAssembly,
  recordRefusedRequest,
  recordReviewChangesRequested,
  recordReviewRejectedAfterPass,
  recordReviewResponse,
  recordOpenBlockingFindings,
  recordTicketFirstPass,
  recordChangeCost,
  recordWebhookEvent,
  traceHttp,
} from "./metrics.js";

const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
const reader = new PeriodicExportingMetricReader({
  exporter,
  exportIntervalMillis: 60_000,
});
const provider = new MeterProvider({ readers: [reader] });

metrics.setGlobalMeterProvider(provider);

async function collected(): Promise<ResourceMetrics> {
  const { resourceMetrics } = await reader.collect();

  return resourceMetrics;
}

function points(name: string, all: ResourceMetrics): DataPoint<unknown>[] {
  return all.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === name)
    .flatMap((metric) => metric.dataPoints as DataPoint<unknown>[]);
}

describe("lore metrics", () => {
  it("counts a failed lore_search_context tool call as one call and one error", async () => {
    recordToolCall({
      tool: "lore_search_context",
      durationMs: 40,
      success: false,
    });

    const all = await collected();
    const [call] = points("lore.tool.calls", all);
    const [error] = points("lore.tool.errors", all);

    expect(call).toMatchObject({
      attributes: { tool: "lore_search_context", success: "false" },
      value: 1,
    });
    expect(error).toMatchObject({
      attributes: { tool: "lore_search_context" },
      value: 1,
    });
  });

  it("counts a station run of pr-ready-check as success and records its duration", async () => {
    recordStationRun({
      station: "pr-ready-check",
      outcome: "success",
      durationMs: 120,
    });

    const all = await collected();
    const [run] = points("lore.station.runs", all);
    const [duration] = points("lore.station.duration_ms", all);

    expect(run).toMatchObject({
      attributes: { station: "pr-ready-check", outcome: "success" },
      value: 1,
    });
    expect(duration?.attributes).toEqual({
      station: "pr-ready-check",
      outcome: "success",
    });
  });

  it("counts a dead bus delivery of github.pull_request.opened", async () => {
    recordBusDelivery("github.pull_request.opened", "dead");

    const [point] = points("lore.bus.deliveries", await collected());

    expect(point).toMatchObject({
      attributes: { event_name: "github.pull_request.opened", result: "dead" },
      value: 1,
    });
  });

  it("counts a joined code-review start", async () => {
    recordFloorStart("code-review", { joined: true });

    const [point] = points("lore.floor.starts", await collected());

    expect(point).toMatchObject({
      attributes: { line: "code-review", joined: "true" },
      value: 1,
    });
  });

  it("counts a parked loop ticket of re-cinq/Otto under the floor's repository github.com/re-cinq/otto", async () => {
    recordLoopTicket("re-cinq/Otto", "parked");

    const [ticket] = points("lore.loop.tickets", await collected());

    expect(ticket).toMatchObject({
      attributes: { repo: "github.com/re-cinq/otto", result: "parked" },
      value: 1,
    });
  });

  it("counts a human changes-requested review after a passed code review of re-cinq/Otto under the floor's repository github.com/re-cinq/otto", async () => {
    recordReviewRejectedAfterPass("re-cinq/Otto");

    const [point] = points(
      "lore.review.rejected_after_pass",
      await collected(),
    );

    expect(point).toMatchObject({
      attributes: { repo: "github.com/re-cinq/otto" },
      value: 1,
    });
  });

  it("counts a first-pass merged ticket of re-cinq/Otto as passed false under github.com/re-cinq/otto", async () => {
    recordTicketFirstPass("re-cinq/Otto", { passed: false });

    const [point] = points("lore.tickets.first_pass", await collected());

    expect(point).toMatchObject({
      attributes: { repo: "github.com/re-cinq/otto", passed: "false" },
      value: 1,
    });
  });

  it("counts a changes-requested review on a loop pull request of re-cinq/Otto under the floor's repository github.com/re-cinq/otto", async () => {
    recordReviewChangesRequested("re-cinq/Otto");

    const [point] = points("lore.review.changes_requested", await collected());

    expect(point).toMatchObject({
      attributes: { repo: "github.com/re-cinq/otto" },
      value: 1,
    });
  });

  it("records a 7200 second queued_to_pr lead time of re-cinq/Otto under github.com/re-cinq/otto", async () => {
    recordTicketLeadTime("re-cinq/Otto", {
      phase: "queued_to_pr",
      seconds: 7200,
    });

    const [lead] = points("lore.ticket.lead_time_seconds", await collected());

    expect(lead).toMatchObject({
      attributes: { repo: "github.com/re-cinq/otto", phase: "queued_to_pr" },
      value: { count: 1, sum: 7200 },
    });
  });

  it("buckets lead times with explicit boundaries from one minute to one week", async () => {
    recordTicketLeadTime("re-cinq/Otto", { phase: "total", seconds: 7200 });

    const lead = points(
      "lore.ticket.lead_time_seconds",
      await collected(),
    ).find((point) => point.attributes.phase === "total");

    expect(lead).toMatchObject({
      value: {
        buckets: {
          boundaries: [
            60, 300, 900, 1800, 3600, 7200, 14400, 28800, 43200, 86400, 172800,
            604800,
          ],
        },
      },
    });
  });

  it("counts a failed Utopia mirror of re-cinq/lore", async () => {
    recordUtopiaMirrorFailure("re-cinq/lore");

    const [failure] = points("lore.utopia.mirror_failures", await collected());

    expect(failure).toMatchObject({
      attributes: { repo: "re-cinq/lore" },
      value: 1,
    });
  });

  it("counts a part of re-cinq/lore's test report the Utopia mirror owes again after no answer", async () => {
    recordCoverageMirrorRetry("re-cinq/lore", "no_answer");

    const [retry] = points(
      "lore.utopia.coverage_mirror_retries",
      await collected(),
    );

    expect(retry).toMatchObject({
      attributes: { repo: "re-cinq/lore", reason: "no_answer" },
      value: 1,
    });
  });

  it("counts a document set write of re-cinq/lore held back behind a later push", async () => {
    recordDocSetHeldBack("re-cinq/lore");

    const [held] = points("lore.utopia.doc_sets_held_back", await collected());

    expect(held).toMatchObject({
      attributes: { repo: "re-cinq/lore" },
      value: 1,
    });
  });

  it("counts a document push of re-cinq/lore that went unordered", async () => {
    recordPushOrderFallback("re-cinq/lore");

    const [fallback] = points(
      "lore.utopia.push_order_fallbacks",
      await collected(),
    );

    expect(fallback).toMatchObject({
      attributes: { repo: "re-cinq/lore" },
      value: 1,
    });
  });

  it("observes the 3 parts re-cinq/lore owes the Utopia mirror and the 90 s age of the oldest", async () => {
    observeCoverageOwed(async () => [
      { repo: "re-cinq/lore", parts: 3, oldestSeconds: 90 },
    ]);

    const all = await collected();

    expect({
      owed: points("lore.utopia.coverage_owed_parts", all),
      oldest: points("lore.utopia.coverage_oldest_owed_seconds", all),
    }).toMatchObject({
      owed: [{ attributes: { repo: "re-cinq/lore" }, value: 3 }],
      oldest: [{ attributes: { repo: "re-cinq/lore" }, value: 90 }],
    });
  });

  it("counts a rework after merge of re-cinq/Lore under github.com/re-cinq/lore", async () => {
    recordReworkAfterMerge("re-cinq/Lore");

    const [rework] = points("lore.rework_after_merge", await collected());

    expect(rework).toMatchObject({
      attributes: { repo: "github.com/re-cinq/lore" },
      value: 1,
    });
  });

  it("counts an empty utopia context assembly", async () => {
    recordContextAssembly({ backend: "utopia", outcome: "empty" });

    const [point] = points("lore.context.assembly", await collected());

    expect(point).toMatchObject({
      attributes: { backend: "utopia", outcome: "empty" },
      value: 1,
    });
  });

  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/github-decides-repo-access/spec.md#FR-130
  it("counts a refused request with the reason repository_not_allowed", async () => {
    recordRefusedRequest("repository_not_allowed");

    const [point] = points("lore.auth.refusals", await collected());

    expect(point).toMatchObject({
      attributes: { reason: "repository_not_allowed" },
      value: 1,
    });
  });

  it("counts a github.push webhook event", async () => {
    recordWebhookEvent("github.push");

    const [point] = points("lore.webhook.events", await collected());

    expect(point).toMatchObject({
      attributes: { event: "github.push" },
      value: 1,
    });
  });

  it("records a claude-sonnet call as 1 call, 300 input, 50 output tokens and 0.02 usd", async () => {
    recordLlmCall({
      model: "claude-sonnet-4-5",
      inputTokens: 300,
      outputTokens: 50,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.02,
      status: "success",
    });

    const all = await collected();
    const call = points("lore.llm.calls", all).find(
      (point) => point.attributes.model === "claude-sonnet-4-5",
    );
    const tokens = points("lore.llm.tokens", all).filter(
      (point) => point.attributes.model === "claude-sonnet-4-5",
    );
    const [cost] = points("lore.llm.cost_usd", all);

    expect(call).toMatchObject({
      attributes: {
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        status: "success",
      },
      value: 1,
    });
    expect(tokens.map((point) => [point.attributes.kind, point.value])).toEqual(
      [
        ["input", 300],
        ["output", 50],
        ["cache_read", 0],
        ["cache_write", 0],
      ],
    );
    expect(cost).toMatchObject({
      attributes: { provider: "anthropic", model: "claude-sonnet-4-5" },
      value: 0.02,
    });
  });

  it("records GET /api/repos/<uuid>/x as GET /api/repos with status 200", async () => {
    traceHttp(
      "GET",
      "/api/repos/0d2b1f8e-1111-2222-3333-444455556666/x?y=1",
      200,
      12,
    );

    const [point] = points("lore.http.requests", await collected());

    expect(point).toMatchObject({
      attributes: { method: "GET", path: "/api/repos", status: "200" },
      value: 1,
    });
  });

  it("observes 5400 seconds of review response for re-cinq/Otto under github.com/re-cinq/otto", async () => {
    recordReviewResponse("re-cinq/Otto", 5400);

    const [point] = points("lore.review.response_seconds", await collected());

    expect(point).toMatchObject({
      attributes: { repo: "github.com/re-cinq/otto" },
      value: { count: 1, sum: 5400 },
    });
  });

  it("observes 5.25 dollars of change cost for re-cinq/Otto under github.com/re-cinq/otto", async () => {
    recordChangeCost("re-cinq/Otto", 5.25);

    const [point] = points("lore.change.cost_usd", await collected());

    expect(point).toMatchObject({
      attributes: { repo: "github.com/re-cinq/otto" },
      value: { count: 1, sum: 5.25 },
    });
  });

  it("buckets change costs from 0.10 to 250 dollars", async () => {
    recordChangeCost("re-cinq/Otto", 5.25);

    const [cost] = points("lore.change.cost_usd", await collected());

    expect(cost).toMatchObject({
      value: {
        buckets: { boundaries: [0.1, 0.5, 1, 2, 5, 10, 20, 50, 100, 250] },
      },
    });
  });

  it("records nothing for a negative count of open blocking findings", async () => {
    recordOpenBlockingFindings("re-cinq/neg", -1);

    const all = await collected();

    expect(
      points("lore.open_blocking_findings", all).filter(
        (point) => point.attributes.repo === "github.com/re-cinq/neg",
      ),
    ).toEqual([]);
    expect(
      points("lore.open_blocking_findings.at_merge", all).filter(
        (point) => point.attributes.repo === "github.com/re-cinq/neg",
      ),
    ).toEqual([]);
  });

  it("records 2 open blocking findings of re-cinq/Open under github.com/re-cinq/open", async () => {
    recordOpenBlockingFindings("re-cinq/Open", 2);

    const found = points("lore.open_blocking_findings", await collected());

    expect(found).toContainEqual(
      expect.objectContaining({
        attributes: { repo: "github.com/re-cinq/open" },
        value: 2,
      }),
    );
  });

  it("labels the ticket, first pass, lead time and change cost of line hash 0123456789abcdef with pipeline_version 0123456789ab", async () => {
    const lineHash = "0123456789abcdef";

    recordLoopTicket("acme/versioned", "merged", lineHash);
    recordTicketFirstPass("acme/versioned", { passed: true, lineHash });
    recordTicketLeadTime(
      "acme/versioned",
      { phase: "total", seconds: 60 },
      lineHash,
    );
    recordChangeCost("acme/versioned", 1, lineHash);
    const all = await collected();

    expect(
      RUN_SERIES.map((name) => attributesOf(name, "acme/versioned", all)),
    ).toEqual([
      [{ ...VERSIONED, result: "merged" }],
      [{ ...VERSIONED, passed: "true" }],
      [{ ...VERSIONED, phase: "total" }],
      [VERSIONED],
    ]);
  });

  it("leaves pipeline_version off the ticket, first pass, lead time and change cost of a run whose line hash is not known", async () => {
    const repo = "github.com/acme/unversioned";

    recordLoopTicket("acme/unversioned", "merged");
    recordTicketFirstPass("acme/unversioned", { passed: true });
    recordTicketLeadTime("acme/unversioned", { phase: "total", seconds: 60 });
    recordChangeCost("acme/unversioned", 1);
    const all = await collected();

    expect(
      RUN_SERIES.map((name) => attributesOf(name, "acme/unversioned", all)),
    ).toEqual([
      [{ repo, result: "merged" }],
      [{ repo, passed: "true" }],
      [{ repo, phase: "total" }],
      [{ repo }],
    ]);
  });

  it.each([NaN, Infinity, -1])(
    "records nothing for a change cost, lead time, review response or open findings of %d",
    async (unknown) => {
      recordChangeCost("acme/unknown", unknown);
      recordTicketLeadTime("acme/unknown", {
        phase: "total",
        seconds: unknown,
      });
      recordReviewResponse("acme/unknown", unknown);
      recordOpenBlockingFindings("acme/unknown", unknown);
      const all = await collected();

      expect(
        MEASURED_SERIES.flatMap((name) =>
          attributesOf(name, "acme/unknown", all),
        ),
      ).toEqual([]);
    },
  );
});

const VERSIONED = {
  repo: "github.com/acme/versioned",
  pipeline_version: "0123456789ab",
};
const RUN_SERIES = [
  "lore.loop.tickets",
  "lore.tickets.first_pass",
  "lore.ticket.lead_time_seconds",
  "lore.change.cost_usd",
];
const MEASURED_SERIES = [
  "lore.change.cost_usd",
  "lore.ticket.lead_time_seconds",
  "lore.review.response_seconds",
  "lore.open_blocking_findings",
  "lore.open_blocking_findings.at_merge",
];

function attributesOf(name: string, repo: string, all: ResourceMetrics) {
  return points(name, all)
    .map((point) => point.attributes)
    .filter((attributes) => attributes.repo === `github.com/${repo}`);
}
