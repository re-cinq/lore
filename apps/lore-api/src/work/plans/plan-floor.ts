// The floor a plan's verbs run on: the floor client's slice they use, its runs reached by repository.
import type { FloorClient } from "@re-cinq/floor-client";
import { floorIfConfigured } from "@re-cinq/lore-shared/floor/floor-client.js";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { runsOf } from "../../outbound/project-boot.js";
import type { PlanFloor } from "./floor-plan-line.js";

/** The floor client's slice a plan's verbs use, its runs reached by repository through `runsOf`: the repository's runs over the client itself unless told otherwise. */
export function planFloorOf(
  client: FloorClient,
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

/** The deployment's own floor for plan verbs, or null where it has none. */
export function planFloorIfConfigured(): PlanFloor | null {
  const client = floorIfConfigured();

  return client && planFloorOf(client, runsOf);
}
