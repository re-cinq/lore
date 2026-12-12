import type { ServerRoute } from "@hapi/hapi";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { OkSchema } from "../../http/ok-schema.js";
import { zodResponse } from "../../http/zod-response.js";

const REPLACED =
  "A repository's agents are no longer edited in the web UI or through this API. Change one with a file in the repository's .lore/agents/ folder (.lore/agents/<name>.md), merged to its default branch.";

const NEVER_ANSWERED = "Never answered: the route refuses with 410";

const AUTH = { ...bearerScope("admin"), ...repoLevel("admin") };

const BASE = "/api/repos/{owner}/{repo}/agent-definitions";

/** A repository's agent writes, retired: its agents change through the files of its own `.lore/agents/` folder. */
export function retiredRepoAgentWriteRoutes(): ServerRoute[] {
  return [
    retiredWrite("POST", BASE, "RepoAgentDefinitionCreateRetired"),
    retiredWrite("PUT", `${BASE}/{name}`, "RepoAgentDefinitionWriteRetired"),
    retiredWrite(
      "DELETE",
      `${BASE}/{name}`,
      "RepoAgentDefinitionRemoveRetired",
    ),
  ];
}

function retiredWrite(
  method: "POST" | "PUT" | "DELETE",
  path: string,
  name: string,
): ServerRoute {
  return {
    method,
    path,
    options: zodResponse(AUTH, OkSchema, { name, description: NEVER_ANSWERED }),
    handler: (): never => {
      throw apiError(410)(REPLACED);
    },
  };
}
