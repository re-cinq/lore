import type { Request } from "@hapi/hapi";
import type { Pool } from "pg";
import type { PlanMeta } from "@re-cinq/planning-document";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import type { Plans } from "@re-cinq/lore-shared/project/plans/plans.js";
import { projectOn } from "../../../outbound/project-boot.js";
import { principalOf } from "../../http/bearer-scope.js";
import { planVerbsFor, type PlanVerbSeams } from "./plan-verbs-for.js";

/** The repository the path names, as `owner/repo`. */
export function pathRepo(request: Request): string {
  const { owner, repo } = request.params;

  return `${owner}/${repo}`;
}

/** The plans of the repository the path names. */
export function pathPlans(pool: Pool, request: Request): Promise<Plans> {
  return plansOf(pool, pathRepo(request));
}

async function plansOf(pool: Pool, repo: string): Promise<Plans> {
  return (await projectOn(pool, repo)).plans;
}

/** The plan with this id, only when it belongs to `repo`: 404 for a plan of another one, as for a plan Lore does not have. */
export async function planInRepo(
  pool: Pool,
  repo: string,
  planId: string,
): Promise<PlanMeta> {
  const plan = await (await plansOf(pool, repo)).get(planId);

  enforceTrue(plan, apiError(404), "plan not found");

  return plan;
}

/** The plan the path names, only when it belongs to the path's repository. */
export async function repoPlan(
  pool: Pool,
  request: Request,
): Promise<PlanMeta> {
  return planInRepo(pool, pathRepo(request), String(request.params.id));
}

/** The plan of `repo` the path's id names, with the verbs of the engine that holds its planning line. */
export async function planInRepoWithVerbs(
  seams: PlanVerbSeams,
  pool: Pool,
  request: Request,
  repo: string,
) {
  return {
    plan: await planInRepo(pool, repo, String(request.params.id)),
    verbs: await planVerbsFor(
      repo,
      seams,
      principalOf(request).user?.githubId ?? undefined,
    ),
  };
}
