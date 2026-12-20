import { metrics } from "@opentelemetry/api";
import { afterEach, expect, it } from "vitest";
import type { LoopRunClosedDeps } from "@re-cinq/lore-shared/backlog/loop-run-closed.js";
import {
  planRun,
  planVisit,
} from "@re-cinq/lore-shared/floor/recorded-plan-floor.js";
import { startPrometheusMetrics } from "@re-cinq/lore-shared/otel/prometheus-metrics.js";
import { runCoordinates } from "../../test-helpers/brief.fixtures.js";
import { settlingLoopTickets, type FloorLoopRun } from "./loop-closed.js";

const PORT = 19491;

afterEach(() => {
  metrics.disable();
});

it("serves lore_tickets_parked_unclear_total on /metrics as 2 story_unclear and 1 decision_needed, leaving a resolved and a deferred ticket out", async () => {
  const started = startPrometheusMetrics({
    serviceName: "lore-stations",
    port: PORT,
  });

  try {
    await settleTicketWhoseDodReported({ outcome: "story_unclear" });
    await settleTicketWhoseDodReported({ outcome: "story_unclear" });
    await settleTicketWhoseDodReported({ outcome: "decision_needed" });
    await settleTicketWhoseDodReported({
      outcome: "changes_requested",
      produced: { dod_resolved: "merged in #2064" },
    });
    await settleTicketWhoseDodReported(
      { outcome: "failed", error: "unclaimed: no worker offers agent" },
      "iteration_max",
    );

    expect(await seriesOn(PORT, "lore_loop_tickets_total")).toContainEqual(
      expect.stringMatching(/result="deferred".* 1$/),
    );
    expect(await seriesOn(PORT, "lore_tickets_parked_unclear_total")).toEqual([
      'lore_tickets_parked_unclear_total{repo="github.com/acme/widgets",reason="decision_needed",otel_scope_name="lore"} 1',
      'lore_tickets_parked_unclear_total{repo="github.com/acme/widgets",reason="story_unclear",otel_scope_name="lore"} 2',
    ]);
  } finally {
    await started.stop();
  }
});

async function settleTicketWhoseDodReported(
  report: Parameters<typeof planVisit>[1],
  runOutcome = "success",
): Promise<void> {
  const settle = settlingLoopTickets(
    {
      run: async () =>
        planRun({
          id: "run-1",
          lineId: "implementation-loop",
          repo: "github.com/acme/widgets",
          outcome: runOutcome,
        }),
      visits: async () => [planVisit("dod", report)],
      isTaskMerged: async () => false,
      closed: portsOf,
    },
    async () => ({ outcome: "success" }),
  );

  await settle(
    {
      visitId: "visit-1",
      ...runCoordinates,
      iteration: 1,
      needs: { run_id: "run-1", line_id: "implementation-loop" },
    },
    {
      read: async () => Buffer.from(""),
      produce: async () => {},
      modelCall: async () => {},
      start: async () => {
        throw new Error("unexpected start");
      },
      signal: new AbortController().signal,
    },
  );
}

function portsOf(settled: FloorLoopRun): LoopRunClosedDeps {
  return {
    listStationRuns: async () => settled.visits,
    getTaskIssueNumber: async () => 7,
    addLabel: async () => {},
    comment: async () => {},
    closeIssue: async () => {},
    closePr: async () => {},
    recordWhy: async () => {},
    emitTick: async () => {},
    priorInfraFailures: async () => 0,
    maxInfraDeferrals: 3,
  };
}

async function seriesOn(port: number, name: string): Promise<string[]> {
  const response = await fetch(`http://127.0.0.1:${port}/metrics`, {
    signal: AbortSignal.timeout(5_000),
  });

  return (await response.text())
    .split("\n")
    .filter((line) => line.startsWith(`${name}{`))
    .toSorted();
}
