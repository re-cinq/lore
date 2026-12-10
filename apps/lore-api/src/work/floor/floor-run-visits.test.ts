import { describe, expect, it } from "vitest";
import type { CostedVisit, FloorClient } from "@re-cinq/floor-client";
import { FLOOR_RUN, FLOOR_VISIT } from "./floor-run.fixtures.js";
import { runVisits } from "./floor-run-visits.js";

type Floor = Pick<FloorClient, "runs" | "stationRuns">;
type VisitsQuery = Parameters<FloorClient["stationRuns"]["list"]>[0];

const visit = (fields: Partial<CostedVisit>): CostedVisit => ({
  ...FLOOR_VISIT,
  nodeId: "gate",
  cost: null,
  ...fields,
});

const CLOSED = visit({
  id: "visit-1",
  iteration: 1,
  brief: { needs: { pr: "7" }, iteration: 1 },
  report: {
    outcome: "rejected",
    produced: { head_sha: "abc123" },
  },
  openedAt: "2026-09-30T10:00:00.000Z",
  finishedAt: "2026-09-30T10:05:00.000Z",
});

const OPEN = visit({
  id: "visit-2",
  iteration: 2,
  brief: { needs: { pr: "7" }, iteration: 2 },
  report: null,
  openedAt: "2026-09-30T10:10:00.000Z",
  finishedAt: null,
});

function floorWith(visits: CostedVisit[]) {
  return floorHolding(visits, { run: FLOOR_RUN, bag: {} });
}

function floorWithoutRun(visits: CostedVisit[]) {
  return floorHolding(visits, null);
}

function floorHolding(
  visits: CostedVisit[],
  found: { run: typeof FLOOR_RUN; bag: Record<string, never> } | null,
) {
  const asked: VisitsQuery[] = [];
  const floor = {
    runs: {
      get: async () => found,
    },
    stationRuns: {
      list: async (query: VisitsQuery) => {
        asked.push(query);

        return visits;
      },
    },
  } as unknown as Floor;

  return { floor, asked };
}

describe("runVisits", () => {
  it("lists node gate's two visits of run-1 oldest first and asks the floor for them", async () => {
    const { floor, asked } = floorWith([OPEN, CLOSED]);

    const visits = await runVisits(floor, "run-1", { node: "gate" });

    expect({ visits, asked }).toEqual({
      visits: [
        {
          id: "visit-1",
          nodeId: "gate",
          iteration: 1,
          openedAt: "2026-09-30T10:00:00.000Z",
          closedAt: "2026-09-30T10:05:00.000Z",
          brief: { needs: { pr: "7" } },
          report: {
            outcome: "rejected",
            produced: { head_sha: "abc123" },
            error: null,
          },
        },
        {
          id: "visit-2",
          nodeId: "gate",
          iteration: 2,
          openedAt: "2026-09-30T10:10:00.000Z",
          closedAt: null,
          brief: { needs: { pr: "7" } },
          report: null,
        },
      ],
      asked: [{ run: "run-1", node: "gate" }],
    });
  });

  it("passes open true to the floor when asked for open visits only", async () => {
    const { floor, asked } = floorWith([OPEN]);

    await runVisits(floor, "run-1", { node: "gate", open: true });

    expect(asked).toEqual([{ run: "run-1", node: "gate", open: true }]);
  });

  it("maps a failed visit's error text and a report without produced to empty produced", async () => {
    const failed = visit({
      id: "visit-3",
      report: { outcome: "failed", error: "pod OOM-killed" },
      finishedAt: "2026-09-30T10:20:00.000Z",
    });
    const { floor } = floorWith([failed]);

    const visits = await runVisits(floor, "run-1", { node: "gate" });

    expect(visits?.map((found) => found.report)).toEqual([
      { outcome: "failed", produced: {}, error: "pod OOM-killed" },
    ]);
  });

  it("returns null for a run the floor does not hold and asks for no visits", async () => {
    const { floor, asked } = floorWithoutRun([CLOSED]);

    const visits = await runVisits(floor, "run-9", { node: "gate" });

    expect({ visits, asked }).toEqual({ visits: null, asked: [] });
  });
});
