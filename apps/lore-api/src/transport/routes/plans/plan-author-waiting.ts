// The planning line parked on a plan's author: an approved plan is reopened so its people can answer. Two doors reach it, the repository's own path for a person and the plan's id alone for the plan-approve run that hands its plan back.

import type { Request, ResponseToolkit, ServerRoute } from "@hapi/hapi";
import type { Pool } from "pg";
import { z } from "zod";
import type { PlanMeta } from "@re-cinq/planning-document";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import type { PlanApprover } from "../../../work/plans/plan-approval.js";
import type { PlanVerbSeams } from "./plan-verbs-for.js";
import { pathRepo, planInRepoWithVerbs } from "./repo-plan.js";
import { planRepoOf } from "../../../work/plans/plan-repo.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { withPool } from "../with-pool.js";

interface AuthorWaitingPorts extends PlanVerbSeams {
  service: PlanApprover & { reopenPlan(planId: string): Promise<PlanMeta> };
  getPool: () => Pool | null;
}

interface PlanReopening {
  ports: AuthorWaitingPorts;
  pool: Pool;
  request: Request;
  repo: string;
}

export function authorWaitingRoutes(ports: AuthorWaitingPorts): ServerRoute[] {
  const { getPool } = ports;
  const served = (serve: typeof serveHandback) =>
    withPool(getPool, (pool, request, h) => serve(ports, pool, request, h));

  return [
    {
      method: "POST",
      path: "/api/repos/{owner}/{repo}/plans/{id}/author-waiting",
      options: AUTHOR_WAITING_OPTIONS,
      handler: served(serveAuthorWaiting),
    },
    {
      method: "POST",
      path: "/api/plans/{id}/author-waiting",
      options: handbackOptions(getPool),
      handler: served(serveHandback),
    },
  ];
}

const AuthorWaitingSchema = z.object({ reopened: z.boolean() });

const AUTHOR_WAITING_OPTIONS = zodResponse(
  { ...bearerScope("write"), ...repoLevel("write") },
  AuthorWaitingSchema,
  {
    name: "PlanOpenedForAuthor",
    description:
      "The planning line parked on the plan's author: an approved plan is reopened so its people can answer; any other plan is left as it is",
    errors: [404],
  },
);

// The plan names its repository, found from the plan's own row; the station's token and a person's level are checked there.
function handbackOptions(getPool: AuthorWaitingPorts["getPool"]) {
  const planRepo = async (request: Request) => {
    const pool = getPool();

    return pool ? planRepoOf(pool, String(request.params.id)) : null;
  };

  return zodResponse(
    {
      ...bearerScope("write"),
      ...repoLevel("write", { from: "record", find: planRepo }),
    },
    AuthorWaitingSchema,
    {
      name: "PlanOpenedForHandback",
      description:
        "A plan-approve run handed its plan back: an approved plan is reopened so its people can answer; any other plan is left as it is",
      errors: [404],
    },
  );
}

function serveAuthorWaiting(
  ports: AuthorWaitingPorts,
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
) {
  return reopenForAuthor({ ports, pool, request, repo: pathRepo(request) }, h);
}

async function serveHandback(
  ports: AuthorWaitingPorts,
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
) {
  const repo = await planRepoOf(pool, String(request.params.id));

  enforceTrue(repo, apiError(404), "plan not found");

  return reopenForAuthor({ ports, pool, request, repo }, h);
}

async function reopenForAuthor(reopening: PlanReopening, h: ResponseToolkit) {
  const { ports, pool, request, repo } = reopening;
  const { plan, verbs } = await planInRepoWithVerbs(ports, pool, request, repo);
  const reopened = await verbs.openForAuthor(plan, (planId) =>
    ports.service.reopenPlan(planId),
  );

  return h.response({ reopened });
}
