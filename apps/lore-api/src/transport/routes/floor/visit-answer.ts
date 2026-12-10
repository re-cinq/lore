// POST /api/assembly-runs/{id}/visits/{visitId}/answer — a station service answers a visit that waits on the external floor.
import type { Request, ResponseToolkit, ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import {
  floorClient,
  floorConfigured,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import {
  answerVisit,
  type VisitAnswer,
  type VisitAnswerRefusal,
  type VisitAnswered,
} from "../../../work/floor/floor-visit-answer.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { onboardedRunLevel } from "../../http/run-repo-guard.js";
import { logStationServiceRefusal } from "../../http/station-service-refusal-log.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { SHIPPED_LINES } from "./line-start-deps.js";

const ROUTE = "POST /api/assembly-runs/{id}/visits/{visitId}/answer";

const STATUS_OF: Record<VisitAnswerRefusal, 403 | 404 | 409> = {
  run_not_found: 404,
  visit_not_found: 404,
  visit_closed: 409,
  line_not_allowed: 403,
  event_not_allowed: 403,
};

const Body = z.object({
  name: z.string().min(1),
  payload: z.object({
    report: z.object({
      outcome: z.string().min(1),
      produced: z.record(z.string(), z.string()).optional(),
      error: z.string().optional(),
    }),
    reportedBy: z.string().min(1).optional(),
  }),
  dedupeKey: z.string().min(1),
});

const VisitAnsweredSchema = z.object({
  deadAt: z.string().nullable(),
  droppedAt: z.string().nullable(),
  lastError: z.string().nullable(),
});

export type VisitAnswerOf = (
  runId: string,
  visitId: string,
  answer: VisitAnswer,
) => Promise<VisitAnswered | VisitAnswerRefusal>;

export const floorVisitAnswer: VisitAnswerOf = (runId, visitId, answer) =>
  floorConfigured()
    ? answerVisit(
        { floor: floorClient(), shippedLines: SHIPPED_LINES },
        runId,
        visitId,
        answer,
      )
    : Promise.resolve("run_not_found");

const VISIT_ANSWER_OPTIONS = zodResponse(
  {
    ...bearerScope("write"),
    ...onboardedRunLevel("write"),
    validate: { payload: zodValidate(Body) },
  },
  VisitAnsweredSchema,
  {
    name: "VisitAnswered",
    description:
      "The floor was told the visit's answer as its station_run.reported event; deadAt, droppedAt and lastError are the event's. 403 for an event other than station_run.reported or a run of a line Lore ships, 404 for a run or visit the floor does not have, 409 for a visit already closed",
    errors: [400, 403, 404, 409],
  },
);

export function visitAnswerRoute(answerOf: VisitAnswerOf): ServerRoute {
  return {
    method: "POST",
    path: "/api/assembly-runs/{id}/visits/{visitId}/answer",
    options: VISIT_ANSWER_OPTIONS,
    handler: (request: Request, h: ResponseToolkit) =>
      serveVisitAnswer(answerOf, request, h),
  };
}

async function serveVisitAnswer(
  answerOf: VisitAnswerOf,
  request: Request,
  h: ResponseToolkit,
) {
  const answered = await answerOf(
    request.params.id as string,
    request.params.visitId as string,
    request.payload as VisitAnswer,
  );

  if (typeof answered !== "string") {
    return h.response(answered);
  }
  const status = STATUS_OF[answered];

  logStationServiceRefusal(status, answered, ROUTE);
  throw apiError(status)(answered);
}
