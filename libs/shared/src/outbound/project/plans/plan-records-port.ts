import type { PlanMeta } from "@re-cinq/planning-document";

/** The plans `lore.plans` holds, read and removed by id or by repository. A plan's document, state and versions belong to the collab server's store in lore-api. */
export interface PlanRecords {
  /** The repository's plans, most recently changed first. */
  list(repo: string): Promise<PlanMeta[]>;
  /** Null for an id that names no plan, a malformed one included. */
  get(planId: string): Promise<PlanMeta | null>;
  /** Removes the plan for good; its state, versions and collab tokens go with it. */
  delete(planId: string): Promise<void>;
}
