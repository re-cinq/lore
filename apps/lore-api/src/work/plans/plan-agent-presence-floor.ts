// The planning agent's presence following the external floor this process is configured with.
import type { FloorClient } from "@re-cinq/floor-client";
import { everyFloorRun } from "@re-cinq/lore-shared/floor/floor-run-pages.js";
import {
  PLANNING_LINE,
  PlanAgentPresence,
  type PlanAgentPresenceDeps,
  type PresenceWriter,
} from "./plan-agent-presence.js";

const RUNS_PER_PAGE = 100;

export function planAgentPresenceOn(
  floor: Pick<FloorClient, "runs" | "stationRuns">,
  writer: PresenceWriter,
  authorWaits: PlanAgentPresenceDeps["authorWaits"],
): PlanAgentPresence {
  return new PlanAgentPresence({
    watchFloor: () => floor.runs.watchFloor(),
    readRun: (runId) => runWithVisits(floor, runId),
    openPlanningRuns: () => openPlanningRunIds(floor),
    writer,
    authorWaits,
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
  const openRuns = await everyFloorRun(
    floor.runs,
    { line: PLANNING_LINE, open: true },
    { limit: RUNS_PER_PAGE },
  );

  return openRuns.map((run) => run.id);
}
