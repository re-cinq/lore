import { zodResponse } from "../../http/zod-response.js";
import { z } from "zod";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { listAllSpecDocuments } from "@re-cinq/lore-shared";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel, SPANS_REPOS } from "../../http/repo-guard.js";
import { serveReadableList } from "./only-readable.js";

/** GET /api/trace/specs — cross-repo spec list for the global viewer (not per-repo, so not via Project). */
/** Every spec the graph holds; empty when no graph is configured. */
const SpecListSchema = z.object({
  specs: z.array(z.record(z.string(), z.unknown())),
});

export function traceSpecsRoute(): ServerRoute {
  return {
    method: "GET",
    path: "/api/trace/specs",
    options: zodResponse(
      { ...bearerScope("read"), ...repoLevel("read", SPANS_REPOS) },
      SpecListSchema,
      {
        name: "SpecList",
        description: "Every spec in the traceability graph",
      },
    ),
    handler: (request, h) => serveSpecList(request, h),
  };
}

/** Every spec the graph holds that the person can read. A deployment with no graph configured answers with an empty list rather than an error — the global viewer is readable before any projection has run. */
function serveSpecList(
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  return serveReadableList(request, h, "specs", listAllSpecDocuments);
}
