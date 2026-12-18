// The floor's own start call, served for an outside station service inside the cluster: the start is decided by the GitHub issue it names and started through Lore so the start is recorded.
import type Boom from "@hapi/boom";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import type { Pool } from "pg";
import { z } from "zod";
import { FloorRunViewSchema } from "@re-cinq/lore-shared/floor/floor-run-view.js";
import { extractBearer } from "@re-cinq/lore-shared/http/bearer.js";
import { zodResponse } from "../../http/zod-response.js";
import { inClusterOnly } from "./git-credential.js";
import {
  bearerRefusal,
  handleLineStart,
  type LineStartDeps,
  type LineStartResult,
  type Problem,
} from "./line-start.js";
import { liveLineStartDeps, liveLineStartTokens } from "./line-start-deps.js";

const PROBLEM_TYPE = "application/problem+json";

const LineStartedRun = z.object({
  run: FloorRunViewSchema,
  joined: z.boolean(),
});

/** The problem document every refusal is answered with: the route's own carry its code as `title` and `type` `about:blank`, a relayed floor refusal the floor's own fields. */
const LineStartProblem = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string(),
});

const ROUTE_DOC = {
  name: "LineStartedRun",
  ownBearer: {
    scheme: "lineStartToken",
    description:
      "The line-start token (LORE_LINE_START_TOKEN) of an outside station service; not a Lore API token",
  },
  description:
    "The run the floor started, or the open run it joined, as the floor's own start call answers",
  problems: {
    name: "LineStartProblem",
    schema: LineStartProblem,
    statuses: {
      400: "invalid_body: the body is not JSON, or not a start lore-api takes; the detail says which part",
      401: "unauthorized: the bearer is not a line-start token this deployment accepts",
      403: "repo_not_allowed, line_not_allowed, issue_closed, starter_below_write, comment_edited or comment_stale",
      404: "repo_not_onboarded, issue_not_found or comment_not_found; a request that came through a proxy is answered hapi's own 404, before its bearer is read",
      409: "run_not_recorded: the floor joined an open run whose start Lore did not record",
      413: "invalid_body: the body is larger than the size limit",
      500: "internal_error: lore-api could not finish the start; its log says why",
      503: "no_floor or github_unavailable",
    },
    plain: [404],
    otherwise:
      "A refusal of the start by the floor, passed on with the floor's own status, title and detail",
  },
};

/** The floor's `POST /assembly-lines/{lineId}/start`, for an outside station service: its own shared bearer (`LORE_LINE_START_TOKEN`) is the auth, so no bearer scope applies. A request that came through the ingress is answered 404 before its bearer or body is read, and a wrong or missing bearer 401 before its body is read; `handleLineStart` checks the bearer again with the body, so a bad body is answered as a problem document. */
export function lineStartRoute(
  getPool: () => Pool | null,
  deps?: LineStartDeps,
): ServerRoute {
  return {
    method: "POST",
    path: "/api/floor/assembly-lines/{lineId}/start",
    options: zodResponse(
      {
        auth: false,
        ext: { onPreAuth: preAuthChecks(deps) },
        payload: { failAction: answerUnreadBody },
      },
      LineStartedRun,
      ROUTE_DOC,
    ),
    handler: (request, h) => serveLineStart(getPool, deps, request, h),
  };
}

/** In order: a request through a proxy is answered 404, then a wrong bearer 401, both before hapi reads the body. */
function preAuthChecks(deps: LineStartDeps | undefined) {
  return [
    { method: inClusterOnly },
    {
      method: (request: Request, h: ResponseToolkit) =>
        answerWrongBearer(deps, request, h),
    },
  ];
}

/** A wrong or missing bearer, or none this process takes, answered `401 unauthorized` before hapi reads the body, so a caller without the token never learns what the body check says. */
function answerWrongBearer(
  deps: LineStartDeps | undefined,
  request: Request,
  h: ResponseToolkit,
): ResponseObject | symbol {
  const refusal = bearerRefusal(
    deps ? deps.tokens : liveLineStartTokens(),
    extractBearer(request.headers.authorization) ?? "",
  );

  if (!refusal) {
    return h.continue;
  }
  logRefusal(String(request.params.lineId), refusal.body);

  return problemResponse(h, refusal.body).takeover();
}

async function serveLineStart(
  getPool: () => Pool | null,
  deps: LineStartDeps | undefined,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const lineId = String(request.params.lineId);

  try {
    return answer(h, lineId, await decide(getPool, deps, lineId, request));
  } catch (error) {
    console.error(
      `[line-start] failed to start ${loggedLineId(lineId)}`,
      error,
    );

    return problemResponse(h, INTERNAL_ERROR);
  }
}

/** A throw that neither GitHub nor the floor answered, such as a failed audit after the start: never hapi's own error page. */
const INTERNAL_ERROR: Problem = {
  type: "about:blank",
  title: "internal_error",
  status: 500,
  detail: "Lore could not finish the line start; its log says why.",
};

function decide(
  getPool: () => Pool | null,
  deps: LineStartDeps | undefined,
  lineId: string,
  request: Request,
): Promise<LineStartResult> {
  return handleLineStart(
    deps ?? liveLineStartDeps(getPool),
    extractBearer(request.headers.authorization) ?? "",
    lineId,
    request.payload,
  );
}

function answer(
  h: ResponseToolkit,
  lineId: string,
  result: LineStartResult,
): ResponseObject {
  if ("run" in result.body) {
    return h.response(result.body).code(result.code);
  }
  logRefusal(lineId, result.body);

  return problemResponse(h, result.body);
}

/** A body hapi could not read, as JSON or within its size limit, answered as a refusal like any other, with hapi's own status. */
function answerUnreadBody(
  request: Request,
  h: ResponseToolkit,
  error?: Error,
): ResponseObject {
  const problem: Problem = {
    type: "about:blank",
    title: "invalid_body",
    status: statusOf(error),
    detail: "The body must be a JSON object within the size limit.",
  };

  logRefusal(String(request.params.lineId), problem);

  return problemResponse(h, problem).takeover();
}

function statusOf(error: Error | undefined): number {
  const boom = error as Partial<Boom.Boom> | undefined;

  return boom?.output?.statusCode ?? 400;
}

/** A refusal is a handled answer, so nothing else records it. Never the bearer or the body. */
function logRefusal(lineId: string, { status, title }: Problem): void {
  console.warn(
    `[line-start] refused ${status} ${title} for ${loggedLineId(lineId)}`,
  );
}

const LOGGED_LINE_ID_LENGTH = 100;

/** The line id is the decoded path segment, read before it is checked: quoted, so a newline in it cannot start a log line of its own, and cut short. */
function loggedLineId(lineId: string): string {
  return JSON.stringify(lineId.slice(0, LOGGED_LINE_ID_LENGTH));
}

function problemResponse(h: ResponseToolkit, problem: Problem): ResponseObject {
  return h.response(problem).code(problem.status).type(PROBLEM_TYPE);
}
