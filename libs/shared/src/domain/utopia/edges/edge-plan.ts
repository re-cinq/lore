// The sets one writer has for one key of its ledger, split into those one request writes and those it does not: a set past the bounds is kept out of the edge route, and its writer keeps what it says in the statement items and counts it, so nothing is lost in silence.

import {
  EDGE_LIMITS,
  edgeSetRequest,
  type EdgeLimits,
  type EdgeSet,
} from "./edge-sets.js";

/** A set left out of the edge route, and why. */
export interface KeptSet {
  key: string;
  reason: string;
}

export interface EdgePlan {
  sets: EdgeSet[];
  kept: KeptSet[];
}

export const NO_EDGE_PLAN: EdgePlan = { sets: [], kept: [] };

export function edgePlanOf(
  sets: readonly EdgeSet[],
  limits: EdgeLimits = EDGE_LIMITS,
): EdgePlan {
  const plans = sets.map((set): EdgePlan => {
    const plan = edgeSetRequest(set, limits);

    return plan.ok
      ? { sets: [set], kept: [] }
      : { sets: [], kept: [{ key: set.key, reason: plan.reason }] };
  });

  return {
    sets: plans.flatMap((plan) => plan.sets),
    kept: plans.flatMap((plan) => plan.kept),
  };
}

/** Two writers' plans for one key, as one. */
export function joinedPlans(...plans: EdgePlan[]): EdgePlan {
  return {
    sets: plans.flatMap((plan) => plan.sets),
    kept: plans.flatMap((plan) => plan.kept),
  };
}
