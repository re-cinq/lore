import { zodResponse } from "../../http/zod-response.js";
import { z } from "zod";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { listAllAdrDocuments } from "@re-cinq/lore-shared";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel, SPANS_REPOS } from "../../http/repo-guard.js";
import { serveReadableList } from "./only-readable.js";

/** GET /api/trace/adrs — cross-repo ADR list for the global viewer (not per-repo, so not via Project). */
/** Every ADR the graph holds; empty when no graph is configured. */
const AdrListSchema = z.object({
  adrs: z.array(z.record(z.string(), z.unknown())),
});

export function traceAdrsRoute(): ServerRoute {
  return {
    method: "GET",
    path: "/api/trace/adrs",
    options: zodResponse(
      { ...bearerScope("read"), ...repoLevel("read", SPANS_REPOS) },
      AdrListSchema,
      {
        name: "AdrList",
        description: "Every ADR in the traceability graph",
      },
    ),
    handler: (request, h) => serveAdrList(request, h),
  };
}

/** Every adr the graph holds that the person can read. A deployment with no graph configured answers with an empty list rather than an error — the global viewer is readable before any projection has run. */
function serveAdrList(
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  return serveReadableList(request, h, "adrs", listAllAdrDocuments);
}
