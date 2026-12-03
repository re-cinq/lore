// The deployment's own floor for plan verbs.
import { floorIfConfigured } from "@re-cinq/lore-shared/floor/floor-client.js";
import type { PlanFloor } from "@re-cinq/lore-shared/project/plans/floor-plan-line.js";
import { planFloorOf } from "@re-cinq/lore-shared/project/plans/plan-floor.js";
import { runsOf } from "../../outbound/project-boot.js";

/** The deployment's own floor for plan verbs, or null where it has none. */
export function planFloorIfConfigured(): PlanFloor | null {
  const client = floorIfConfigured();

  return client && planFloorOf(client, runsOf);
}
