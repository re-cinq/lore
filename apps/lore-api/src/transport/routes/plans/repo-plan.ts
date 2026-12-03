import type { Request } from "@hapi/hapi";
import type { Pool } from "pg";
import type { PlanMeta } from "@re-cinq/planning-document";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import type { Plans } from "@re-cinq/lore-shared/project/plans/plans.js";
import { projectOn } from "../../../outbound/project-boot.js";

/** The repository the path names, as `owner/repo`. */
export function pathRepo(request: Request): string {
  const { owner, repo } = request.params;

  return `${owner}/${repo}`;
}

/** The plans of the repository the path names. */
export async function pathPlans(pool: Pool, request: Request): Promise<Plans> {
  return (await projectOn(pool, pathRepo(request))).plans;
}

/** The plan the path names, only when it belongs to the path's repository: 404 for a plan of another one, as for a plan Lore does not have. */
export async function repoPlan(
  pool: Pool,
  request: Request,
): Promise<PlanMeta> {
  const plans = await pathPlans(pool, request);
  const plan = await plans.get(String(request.params.id));

  enforceTrue(plan, apiError(404), "plan not found");

  return plan;
}
