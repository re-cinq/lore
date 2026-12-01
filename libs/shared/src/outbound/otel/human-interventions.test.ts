import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import { metrics } from "@opentelemetry/api";
import { describe, expect, it } from "vitest";
import { recordHumanIntervention } from "./metrics.js";

const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
const reader = new PeriodicExportingMetricReader({
  exporter,
  exportIntervalMillis: 60_000,
});

metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));

describe("recordHumanIntervention", () => {
  it("counts a park_answered intervention of Acme/App under the floor's repository github.com/acme/app", async () => {
    recordHumanIntervention("Acme/App", "park_answered");

    const { resourceMetrics } = await reader.collect();
    const points = resourceMetrics.scopeMetrics
      .flatMap((s) => s.metrics)
      .filter((m) => m.descriptor.name === "lore.human.interventions")
      .flatMap((m) => [...m.dataPoints]);

    expect(points).toMatchObject([
      {
        attributes: { repo: "github.com/acme/app", kind: "park_answered" },
        value: 1,
      },
    ]);
  });
});
