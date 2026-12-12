import {
  repoOf,
  PackAwareAgentSchema,
  withPackManaged,
} from "./agent-common.js";
import { packManagedNames } from "@re-cinq/lore-shared/project/settings/pack-sync-store.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { Pool } from "pg";
import { rethrowBoom, apiError } from "@re-cinq/lore-shared/http/api-error.js";
import type { ResponseObject, ResponseToolkit, ServerRoute } from "@hapi/hapi";

import { z } from "zod";
import { projectFor } from "../../../outbound/project-boot.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import type { Request } from "@hapi/hapi";

const BASE = "/api/repos/{owner}/{repo}/agent-definitions";

/** GET answers with ONE definition when a name is given, the list when it is not. */
const AgentReadSchema = z.union([
  PackAwareAgentSchema,
  z.object({ agents: z.array(PackAwareAgentSchema) }),
]);

export function agentsGetRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: `${BASE}/{name?}`,
    options: zodResponse(
      { ...bearerScope("read"), ...repoLevel("read") },
      AgentReadSchema,
      {
        name: "AgentDefinitionRead",
        description: "One resolved agent definition, or the repo's list",
        errors: [404],
      },
    ),
    handler: (request, h) => serveAgentsGet(getPool, request, h),
  };
}

/** Reads the definitions in force for a repo: the per-repo row where there is one, else the org default, so a caller sees what would actually run. */
async function serveAgentsGet(
  getPool: () => Pool | null,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const pool = getPool();

  enforceTrue(pool, apiError(503), "database unavailable");

  try {
    return await readAgentDefinitions(pool, request, h);
  } catch (err) {
    // A guard's refusal already carries its status; only an unexpected failure is this block's to shape.
    rethrowBoom(err);

    console.error("[agents] route failed:", err);

    return h.response({ error: "internal" }).code(500);
  }
}

/** One resolved definition when a name is given, the repo's whole list when it is not. */
async function readAgentDefinitions(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const project = await projectFor(repoOf(request.params));
  const name = request.params.name as string | undefined;
  const packAgents = await packManagedNames(pool, "agents");

  if (!name) {
    return h.response({
      agents: withPackManaged(await project.agentDefs.list(), packAgents),
    });
  }

  const def = await project.agentDefs.resolve(name);

  enforceTrue(def, apiError(404, { name }), "agent definition not found");

  return h.response(withPackManaged([def], packAgents)[0]);
}
