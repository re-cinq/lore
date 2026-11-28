import type { ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import { floorIfConfigured } from "@re-cinq/lore-shared/floor/floor-client.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { zodResponse } from "../../http/zod-response.js";
import { clusterModels } from "../../../work/agents/cluster-models.js";

// The models the floor's live clusters can run, read from each cluster's catalog in the floor's /version. Lore keeps no copy.

const AgentDefinitionModelsResponse = z.object({
  verified: z.boolean(),
  models: z.array(z.string()),
  clusters: z.array(
    z.object({
      id: z.string(),
      refreshedAt: z.string().nullable(),
      errors: z.array(z.string()),
    }),
  ),
});

/** The floor's raw `GET /version`, or null on a deployment that was given no floor. */
const floorVersion = (): Promise<unknown> | null =>
  floorIfConfigured()?.health.version() ?? null;

export function agentModelsRoute(
  version: () => Promise<unknown> | null = floorVersion,
): ServerRoute {
  return {
    method: "GET",
    path: "/api/agent-definitions/models",
    options: zodResponse(bearerScope("read"), AgentDefinitionModelsResponse, {
      name: "AgentDefinitionModels",
      description:
        "The models the live clusters' catalogs list, and each cluster's refresh time and vendor errors, as the floor reports them; unverified when no cluster has a catalog",
    }),
    handler: async (_request, h) => h.response(clusterModels(await version())),
  };
}
