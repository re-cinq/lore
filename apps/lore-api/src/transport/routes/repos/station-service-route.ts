import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import type { Project } from "@re-cinq/lore-shared";
import type { z } from "zod";
import { projectFor } from "../../../outbound/project-boot.js";
import { actingEnv } from "../../http/acting-env.js";
import { stationServiceRepoLevel } from "../../http/onboarded-repo-guard.js";
import { bearerScope } from "../../http/bearer-scope.js";
import {
  zodResponse,
  type DeclaredErrorStatus,
} from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { githubFailureResponse } from "./github-read.js";
import { repoOf } from "./station-helpers.js";

// One route of the repository work a station service that is not Lore's does through lore-api: its guard, its checked request and answer, and how a failed GitHub read answers.

type Level = "read" | "write";

export interface ServiceRoute {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  level: Level;
  params: z.ZodType;
  query?: z.ZodType;
  payload?: z.ZodType;
  schema: z.ZodType;
  errors?: DeclaredErrorStatus[];
  doc: { name: string; description: string };
  answer: (project: Project, request: Request) => Promise<object>;
}

/** Runs once the answer is made and before it is sent: where a write is audited. */
export type AfterAnswer = (
  request: Request,
  repo: string,
  answer: object,
) => Promise<void>;

const nothingAfter: AfterAnswer = async () => {};

export function serviceRoute(
  spec: ServiceRoute,
  resource: string,
  afterAnswer: AfterAnswer = nothingAfter,
): ServerRoute {
  return {
    method: spec.method,
    path: spec.path,
    options: optionsOf(spec),
    handler: (request, h) => serve({ spec, resource, afterAnswer }, request, h),
  };
}

function optionsOf(spec: ServiceRoute) {
  const checked = spec.payload || spec.query;
  const base: DeclaredErrorStatus[] = checked ? [400, 404] : [404];

  return zodResponse(
    {
      ...bearerScope(spec.level),
      ...stationServiceRepoLevel(spec.level),
      validate: {
        params: zodValidate(spec.params),
        ...(spec.query ? { query: zodValidate(spec.query) } : {}),
        ...(spec.payload ? { payload: zodValidate(spec.payload) } : {}),
      },
    },
    spec.schema,
    {
      ...spec.doc,
      errors: [...base, ...(spec.errors ?? [])],
    },
  );
}

interface Served {
  spec: ServiceRoute;
  resource: string;
  afterAnswer: AfterAnswer;
}

async function serve(
  { spec, resource, afterAnswer }: Served,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  try {
    const repo = repoOf(request.params);
    const project = await projectFor(repo, await actingEnv(request));
    const answer = await spec.answer(project, request);

    await afterAnswer(request, repo, answer);

    return h.response(answer);
  } catch (err) {
    return githubFailureResponse(err, h, resource);
  }
}
