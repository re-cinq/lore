// A planning line that waits on its plan's author needs that plan open for writing: an approved plan is read-only, so its people could resolve no finding and approve nothing (specs/7-feature-planning/spec.md FR-24.23).
import type { ParkedVisit } from "@re-cinq/lore-shared/project/plans/floor-plan-runs.js";
import { reopenWhenAuthorWaits } from "@re-cinq/lore-shared/project/plans/planning-line.js";

/** A planning run waiting on its author, and the plan it waits for. */
export interface AuthorWait {
  planId: string;
  parked: ParkedVisit;
}

export interface AuthorWaitDeps {
  /** The plan as stored; null for one this deployment does not hold. */
  planOf(planId: string): Promise<{ id: string; status: string } | null>;
  reopen(planId: string): Promise<unknown>;
}

/** Reopens the plan a line waits on when it is approved, and answers whether it did; a draft is left as it is. */
export function openPlanForAuthor(
  deps: AuthorWaitDeps,
): (wait: AuthorWait) => Promise<boolean> {
  return async ({ planId, parked }) => {
    const plan = await deps.planOf(planId);

    return plan
      ? reopenWhenAuthorWaits(
          { parkedAuthor: parked, handingBack: false },
          plan,
          deps.reopen,
        )
      : false;
  };
}
