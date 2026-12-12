import type { ServerRoute } from "@hapi/hapi";
import type { Pool } from "pg";
import { agentDefinitionUsageRoute } from "./usage.js";
import { agentDefinitionActivityRoute } from "./activity.js";
import { orgAgentDefinitionsRoute } from "./org-list.js";
import { agentPresenceRoute } from "./presence.js";
import { agentModelsRoute } from "./models.js";
import { retiredOrgAgentWriteRoutes } from "./org-retired.js";
import { retiredRepoAgentWriteRoutes } from "./repo-retired.js";
import { agentsGetRoute } from "./agents.js";

/** The recipes a run resolves by name, read here. */
export function agentDefinitionRoutes(
  getPool: () => Pool | null,
): ServerRoute[] {
  return [
    agentsGetRoute(getPool),
    agentDefinitionUsageRoute(),
    agentDefinitionActivityRoute(getPool),
    orgAgentDefinitionsRoute(getPool),
    agentPresenceRoute(),
    agentModelsRoute(),
    ...retiredOrgAgentWriteRoutes(),
    ...retiredRepoAgentWriteRoutes(),
  ];
}
