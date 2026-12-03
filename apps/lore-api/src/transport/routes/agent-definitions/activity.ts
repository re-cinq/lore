import type {
  Request,
  ResponseToolkit,
  ResponseObject,
  ServerRoute,
} from "@hapi/hapi";
import type { Pool } from "pg";
import { z } from "zod";
import type { Project } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import type { AgentActivity } from "@re-cinq/lore-shared/project/agents/agent-activity.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { repoFullName } from "../common-schemas.js";
import { projectOn } from "../../../outbound/project-boot.js";
import {
  orgActivity,
  readDefinitionActivity,
} from "../../../work/agents/definition-activity.js";

const ActivityQuery = z.object({
  repo: repoFullName.max(200).optional(),
});

const ActivityResponse = z.object({
  since: z.string(),
  activity: z.array(
    z.object({
      name: z.string(),
      visits: z.number(),
      cost_usd: z.number(),
      tokens_in: z.number(),
      tokens_out: z.number(),
    }),
  ),
});

/** Where the route reads: the organisation's activity (null with no floor), and the Project a repository's own activity comes through. */
export interface ActivitySources {
  org: () => AgentActivity | null;
  projectOf: (pool: Pool, repo: string) => Promise<Project>;
}

const PRODUCTION_SOURCES: ActivitySources = {
  org: orgActivity,
  projectOf: (pool, repo) => projectOn(pool, repo),
};

const ACTIVITY_OPTIONS = zodResponse(
  {
    ...bearerScope("read"),
    ...repoLevel("read", { from: "query", name: "repo" }),
    validate: { query: zodValidate(ActivityQuery) },
  },
  ActivityResponse,
  {
    name: "AgentDefinitionActivity",
    description:
      "Each agent definition's floor visits, cost and tokens over the last 30 days, org-wide or, given ?repo=, on that repository's runs alone; 503 on a deployment given no floor, whose activity is unknown rather than none",
  },
);

export function agentDefinitionActivityRoute(
  getPool: () => Pool | null,
  sources: ActivitySources = PRODUCTION_SOURCES,
): ServerRoute {
  return {
    method: "GET",
    path: "/api/agent-definitions/activity",
    options: ACTIVITY_OPTIONS,
    handler: (request, h) => serveActivity(getPool, sources, request, h),
  };
}

/** The organisation's activity, or one repository's when the query names it. */
async function serveActivity(
  getPool: () => Pool | null,
  sources: ActivitySources,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const { repo } = request.query as z.infer<typeof ActivityQuery>;
  const activity = repo
    ? await repoActivity(getPool(), sources, repo)
    : orgActivityOrRefuse(sources);

  return h.response(
    activityResponse(await readDefinitionActivity(activity, new Date())),
  );
}

/** The organisation's activity; refused 503 on a deployment given no floor, whose activity is unknown rather than none. */
function orgActivityOrRefuse({ org }: ActivitySources): AgentActivity {
  const activity = org();

  enforceTrue(activity, apiError(503), "floor unavailable");

  return activity;
}

/** One repository's agent activity, read through its Project (one per repository whatever case the caller typed), whose runs refuse 503 on a deployment given no floor. */
async function repoActivity(
  pool: Pool | null,
  { projectOf }: ActivitySources,
  repo: string,
): Promise<AgentActivity> {
  enforceTrue(pool, apiError(503), "db not configured");

  return (await projectOf(pool, repo.toLowerCase())).agentActivity;
}

/** The wire's snake_case from the floor read. */
function activityResponse({
  since,
  activity,
}: Awaited<ReturnType<typeof readDefinitionActivity>>) {
  return {
    since,
    activity: activity.map((entry) => ({
      name: entry.name,
      visits: entry.visits,
      cost_usd: entry.costUsd,
      tokens_in: entry.tokensIn,
      tokens_out: entry.tokensOut,
    })),
  };
}
