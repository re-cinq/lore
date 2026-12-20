import { metrics } from "@opentelemetry/api";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import { expect, it } from "vitest";
import { handleLoopRunClosed, type StationVisit } from "./loop-run-closed.js";

const reader = new PeriodicExportingMetricReader({
  exporter: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE),
  exportIntervalMillis: 60_000,
});

metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));

it("counts the parked ticket of a run on line hash 0123456789abcdef under pipeline_version 0123456789ab", async () => {
  await closeLoopRun("acme/widgets", "iteration_max");

  expect(await pointsOf("lore.loop.tickets", "acme/widgets")).toEqual([
    {
      repo: "github.com/acme/widgets",
      result: "parked",
      pipeline_version: "0123456789ab",
      value: 1,
    },
  ]);
});

it.each(["story_unclear", "rule_unclear", "decision_needed"])(
  "counts 1 unclear parked ticket with reason %s when the definition of done ends on it",
  async (reason) => {
    const repo = `Acme/${reason}`;

    await closeLoopRun(repo, "completed", dodEndingOn(reason));

    expect(await pointsOf("lore.tickets.parked_unclear", repo)).toEqual([
      { repo: `github.com/acme/${reason}`, reason, value: 1 },
    ]);
  },
);

it.each([
  ["resolved", dodEndingOn("story_unclear", "already resolved: #2064")],
  ["older-line", dodEndingOn("changes_requested", "no observable claim")],
  ["crashed", dodEndingOn("failed")],
  ["stuck-round", endingOn("tdd-round", "story_unclear")],
])(
  "counts no unclear parked ticket for the %s definition of done",
  async (name, visits) => {
    await closeLoopRun(`acme/${name}`, "completed", visits);

    expect(
      await pointsOf("lore.tickets.parked_unclear", `acme/${name}`),
    ).toEqual([]);
  },
);

function dodEndingOn(outcome: string, failureDetail?: string): StationVisit[] {
  return endingOn("dod", outcome, failureDetail);
}

function endingOn(
  nodeId: string,
  outcome: string,
  failureDetail?: string,
): StationVisit[] {
  return [
    { nodeId, iteration: 1, outcome, failureDetail },
    { nodeId: "retrospective", iteration: 1, outcome: "success" },
  ];
}

async function closeLoopRun(
  repo: string,
  outcome: string,
  visits: StationVisit[] = [],
): Promise<void> {
  await handleLoopRunClosed(
    {
      id: "run-1",
      repo,
      blueprintName: "implementation-loop",
      lineHash: "0123456789abcdef",
      args: {},
      graph: null,
    },
    outcome,
    undefined,
    {
      getTaskIssueNumber: async () => null,
      listStationRuns: async () => visits,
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
}

async function pointsOf(name: string, repo: string) {
  const { resourceMetrics } = await reader.collect();
  const series = resourceMetrics.scopeMetrics
    .flatMap((scope) => scope.metrics)
    .find((metric) => metric.descriptor.name === name);
  const points = (series?.dataPoints ?? []).map(({ attributes, value }) => ({
    ...attributes,
    value,
  }));

  return points.filter(
    (point) =>
      "repo" in point && point.repo === `github.com/${repo.toLowerCase()}`,
  );
}
