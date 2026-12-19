// The planning agent's presence following the external floor this process is configured with.
import type { FloorClient } from "@re-cinq/floor-client";
import { everyFloorRun } from "@re-cinq/lore-shared/floor/floor-run-pages.js";
import { PLANNING_LINES_IN_USE } from "@re-cinq/lore-shared/project/plans/plan-run.js";
import {
  PlanAgentPresence,
  type PresenceWriter,
} from "./plan-agent-presence.js";

const RUNS_PER_PAGE = 100;

export function planAgentPresenceOn(
  floor: Pick<FloorClient, "runs" | "stationRuns">,
  writer: PresenceWriter,
): PlanAgentPresence {
  return new PlanAgentPresence({
    watchFloor: () => floor.runs.watchFloor(),
    readRun: (runId) => runWithVisits(floor, runId),
    openPlanningRuns: () => openPlanningRunIds(floor),
    writer,
  });
}

async function runWithVisits(
  floor: Pick<FloorClient, "runs" | "stationRuns">,
  runId: string,
) {
  const found = await floor.runs.get(runId);

  return found
    ? { run: found.run, visits: await floor.stationRuns.list({ run: runId }) }
    : null;
}

async function openPlanningRunIds(
  floor: Pick<FloorClient, "runs">,
): Promise<string[]> {
  const openRuns = await Promise.all(
    PLANNING_LINES_IN_USE.map((line) =>
      everyFloorRun(floor.runs, { line, open: true }, { limit: RUNS_PER_PAGE }),
    ),
  );

  return openRuns.flat().map((run) => run.id);
}
