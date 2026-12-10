// GET /api/assembly-runs/{id}/visits — one node's visits of a run the external floor holds, oldest first. A run the floor does not have has none.
import type { Request, ResponseToolkit, ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  floorClient,
  floorConfigured,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import {
  runVisits,
  type RunVisit,
} from "../../../work/floor/floor-run-visits.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { onboardedRunLevel } from "../../http/run-repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";

const Query = z.object({
  node: z.string().min(1),
  open: z
    .enum(["true", "false"])
    .transform((flag) => flag === "true")
    .optional(),
});

type VisitsQuery = z.infer<typeof Query>;

const RunVisitSchema = z.object({
  id: z.string(),
  nodeId: z.string(),
  iteration: z.number(),
  openedAt: z.string(),
  closedAt: z.string().nullable(),
  brief: z.object({ needs: z.record(z.string(), z.string()) }),
  report: z
    .object({
      outcome: z.string(),
      produced: z.record(z.string(), z.string()),
      error: z.string().nullable(),
    })
    .nullable(),
});

const RunVisitsSchema = z.object({ visits: z.array(RunVisitSchema) });

export type RunVisitsOf = (
  runId: string,
  query: { node: string; open?: boolean },
) => Promise<RunVisit[] | null>;

/** The floor's visits, when a floor is configured; a deployment without one has none to show. */
export const floorRunVisits: RunVisitsOf = (runId, query) =>
  floorConfigured()
    ? runVisits(floorClient(), runId, query)
    : Promise.resolve(null);

const RUN_VISITS_OPTIONS = zodResponse(
  {
    ...bearerScope("read"),
    ...onboardedRunLevel("read"),
    validate: { query: zodValidate(Query) },
  },
  RunVisitsSchema,
  {
    name: "RunVisits",
    description:
      "One node's visits of a run the external floor holds, oldest first: each visit's iteration, times, the items it was briefed with and, once closed, its outcome, produced items and error; open=true lists only visits still open; 404 for a run the floor does not have",
    errors: [400, 404],
  },
);

export function runVisitsRoute(visitsOf: RunVisitsOf): ServerRoute {
  return {
    method: "GET",
    path: "/api/assembly-runs/{id}/visits",
    options: RUN_VISITS_OPTIONS,
    handler: (request: Request, h: ResponseToolkit) =>
      serveRunVisits(visitsOf, request, h),
  };
}

async function serveRunVisits(
  visitsOf: RunVisitsOf,
  request: Request,
  h: ResponseToolkit,
) {
  const query = request.query as VisitsQuery;
  const visits = await visitsOf(request.params.id as string, query);

  enforceTrue(visits !== null, apiError(404), "run not found");

  return h.response({ visits });
}
