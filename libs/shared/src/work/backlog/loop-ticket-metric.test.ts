import { metrics } from "@opentelemetry/api";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { handleLoopRunClosed } from "./loop-run-closed.js";

const reader = new PeriodicExportingMetricReader({
  exporter: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE),
  exportIntervalMillis: 60_000,
});

metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));

it("counts the parked ticket of a run on line hash 0123456789abcdef under pipeline_version 0123456789ab", async () => {
  await handleLoopRunClosed(
    {
      id: "run-1",
      repo: "acme/widgets",
      blueprintName: "implementation-loop",
      lineHash: "0123456789abcdef",
      args: {},
      graph: null,
    },
    "iteration_max",
    undefined,
    {
      getTaskIssueNumber: async () => null,
      listStationRuns: async () => [],
      addLabel: async () => {},
      comment: async () => {},
      closeIssue: async () => {},
      closePr: async () => {},
      recordWhy: async () => {},
      emitTick: async () => {},
      priorInfraFailures: async () => 0,
      maxInfraDeferrals: 3,
    },
  );
  const { resourceMetrics } = await reader.collect();
  const tickets = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .find((metric) => metric.descriptor.name === "lore.loop.tickets");

  expect(tickets?.dataPoints).toMatchObject([
    {
      attributes: {
        repo: "github.com/acme/widgets",
        result: "parked",
        pipeline_version: "0123456789ab",
      },
      value: 1,
    },
  ]);
});
