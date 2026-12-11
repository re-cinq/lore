import { describe, expect, it } from "vitest";
import { metrics } from "@opentelemetry/api";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
  type DataPoint,
  type Histogram,
} from "@opentelemetry/sdk-metrics";
import {
  observePendingLagProbes,
  recordLagProbe,
  recordTraceComparison,
  recordTraceRead,
} from "./trace-metrics.js";

const reader = new PeriodicExportingMetricReader({
  exporter: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE),
  exportIntervalMillis: 60_000,
});

metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));

async function points(name: string): Promise<DataPoint<unknown>[]> {
  const { resourceMetrics } = await reader.collect();

  return resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === name)
    .flatMap((metric) => metric.dataPoints as DataPoint<unknown>[]);
}

describe("trace metrics", () => {
  it("counts a failed testsCovering read of the Utopia adapter under outcome error", async () => {
    recordTraceRead("testsCovering", "error");

    expect(await points("lore.trace.reads")).toMatchObject([
      {
        attributes: {
          backend: "utopia",
          read: "testsCovering",
          outcome: "error",
        },
        value: 1,
      },
    ]);
  });

  it("counts one compared document read of o/r as different and its three differences", async () => {
    recordTraceComparison({
      read: "document",
      repo: "o/r",
      outcome: "different",
      differences: 3,
    });

    expect(await points("lore.trace.comparisons")).toMatchObject([
      {
        attributes: { repo: "o/r", read: "document", outcome: "different" },
        value: 1,
      },
    ]);
    expect(await points("lore.trace.differences")).toMatchObject([
      { attributes: { repo: "o/r", read: "document" }, value: 3 },
    ]);
  });

  it("counts a compared listSpecs read that agreed as same and adds no difference", async () => {
    recordTraceComparison({
      read: "listSpecs",
      repo: "o/same",
      outcome: "same",
      differences: 0,
    });

    const differences = await points("lore.trace.differences");

    expect(
      differences.filter((point) => point.attributes.repo === "o/same"),
    ).toEqual([]);
  });

  it("records a probe shown 42 s after a lore-ingest post in the lag histogram and counts it as shown", async () => {
    recordLagProbe({
      repo: "o/r",
      trigger: "lore-ingest",
      result: "shown",
      seconds: 42,
    });

    const [lag] = (await points(
      "lore.utopia.marker_read_lag_seconds",
    )) as DataPoint<Histogram>[];

    expect(lag).toMatchObject({
      attributes: { repo: "o/r", trigger: "lore-ingest" },
      value: { count: 1, sum: 42 },
    });
    expect(lag?.value.buckets.boundaries).toContain(300);
    expect(await points("lore.utopia.marker_probes")).toMatchObject([
      {
        attributes: { repo: "o/r", trigger: "lore-ingest", result: "shown" },
        value: 1,
      },
    ]);
  });

  it("counts a skipped probe and records no lag for it", async () => {
    recordLagProbe({
      repo: "o/skip",
      trigger: "lore-tests",
      result: "skipped",
    });

    const lags = await points("lore.utopia.marker_read_lag_seconds");

    expect(lags.filter((point) => point.attributes.repo === "o/skip")).toEqual(
      [],
    );
  });

  it("observes a probe of o/r that has waited 90 s, then zero once it waits no more", async () => {
    let pending = [
      { repo: "o/r", trigger: "lore-tests" as const, seconds: 90 },
    ];

    observePendingLagProbes(async () => pending);

    expect(await points("lore.utopia.marker_pending_seconds")).toMatchObject([
      { attributes: { repo: "o/r", trigger: "lore-tests" }, value: 90 },
    ]);
    pending = [];
    expect(await points("lore.utopia.marker_pending_seconds")).toMatchObject([
      { attributes: { repo: "o/r", trigger: "lore-tests" }, value: 0 },
    ]);
  });
});
