import type { ServerRoute } from "@hapi/hapi";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { OkSchema } from "../../http/ok-schema.js";
import { zodResponse } from "../../http/zod-response.js";

const REPLACED =
  "An organisation's agent defaults are no longer edited in the web UI or through this API. Change one in the organisation pack (LORE_PACK_REPO); an install with no pack runs the agents Lore ships.";

/** The org default's write and archive, retired: an install changes an organisation default through its organisation pack. */
export function retiredOrgAgentWriteRoutes(): ServerRoute[] {
  return [
    retiredWrite("PUT", "OrgAgentDefinitionWriteRetired"),
    retiredWrite("DELETE", "OrgAgentDefinitionArchiveRetired"),
  ];
}

function retiredWrite(method: "PUT" | "DELETE", name: string): ServerRoute {
  return {
    method,
    path: "/api/agent-definitions/{name}",
    options: zodResponse(bearerScope("admin"), OkSchema, {
      name,
      description: "Never answered: the route refuses with 410",
    }),
    handler: (): never => {
      throw apiError(410)(REPLACED);
    },
  };
}
