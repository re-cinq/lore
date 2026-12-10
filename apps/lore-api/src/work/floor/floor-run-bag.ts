// A run's bag as the external floor holds it now (run-viz FR4.4n): every item the line has put there, by name. The floor keeps no history of it, so this is the bag at the moment of the read.
import type { FloorClient, Item } from "@re-cinq/floor-client";
import { loreRepoOf } from "@re-cinq/lore-shared/floor/floor-items.js";

export type BagFloor = Pick<FloorClient, "runs">;

export interface RunBag {
  run: {
    id: string;
    repo: string | null;
    lineId: string;
    outcome: string | null;
    reason: string | null;
  };
  bag: Record<string, Item>;
}

/** Null for a run the floor does not have. */
export async function runBag(
  floor: BagFloor,
  runId: string,
): Promise<RunBag | null> {
  const found = await floor.runs.get(runId);

  if (!found) {
    return null;
  }

  const { run, bag } = found;

  return {
    run: {
      id: run.id,
      repo: run.repo === null ? null : loreRepoOf(run.repo),
      lineId: run.lineId,
      outcome: run.outcome,
      reason: run.reason,
    },
    bag,
  };
}
