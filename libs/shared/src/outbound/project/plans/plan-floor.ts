// The floor a plan's verbs run on: the runs port's slices they use, its runs reached by repository.
import { FloorRuns } from "../runs/runs.js";
import type { RunsPort } from "../runs/runs-port.js";
import type { PlanFloor } from "./floor-plan-line.js";

/** The floor slices a plan's verbs use, its runs reached by repository through `runsOf`: the repository's runs over the same floor unless told otherwise. */
export function planFloorOf(
  client: RunsPort,
  runsOf: PlanFloor["runsOf"] = async (repo) => new FloorRuns(repo, client),
): PlanFloor {
  return {
    runsOf,
    runs: client.runs,
    lines: client.lines,
    events: client.events,
    blobs: client.blobs,
    stationRuns: client.stationRuns,
  };
}
