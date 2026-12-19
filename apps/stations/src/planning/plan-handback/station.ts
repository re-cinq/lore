// A `plan-approve` run hands its plan back to its people here (the spec analysis asked a question, the spec gate gave up, or Reopen sent the spec PR back): lore-api reopens the approved plan so they can Refine and Approve again (specs/7-feature-planning FR-24.23).

import {
  defineStation,
  type Handle,
  type RunningStation,
} from "@re-cinq/floor-station";
import { requestPlan } from "../plan-api.js";
import { settled } from "../settled.js";

export interface PlanHandbackDeps {
  /** Asks lore-api to reopen the plan, so its people can Refine and Approve again. */
  handBack(planId: string): Promise<void>;
}

export function planHandbackHandle(deps: PlanHandbackDeps): Handle {
  return (brief) => settled(() => deps.handBack(brief.needs.plan_id));
}

const productionDeps: PlanHandbackDeps = {
  handBack: async (planId) => {
    await requestPlan(`${planId}/author-waiting`, { method: "POST" });
  },
};

export function startPlanHandbackStation(): RunningStation {
  return defineStation("plan-handback", planHandbackHandle(productionDeps));
}
