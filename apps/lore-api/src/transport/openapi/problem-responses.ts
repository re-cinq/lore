/** The responses of a route that answers its refusals as problem documents of its own (RFC 9457): each status it names, and the `default` for a status it relays. */

import type { ProblemResponses } from "../http/zod-response.js";

type JsonSchema = Record<string, unknown>;

const PLAIN_ERROR = {
  "application/json": { schema: { $ref: "#/components/schemas/Error" } },
};

/** The problem responses a route declares, replacing the shared ones of the same status; none for a route that declares none. */
export function problemResponses(
  problems: ProblemResponses | undefined,
): Record<string, JsonSchema> {
  if (!problems) {
    return {};
  }
  const body = problemBody(problems.name);
  const otherwise = problems.otherwise
    ? [["default", { description: problems.otherwise, content: body }]]
    : [];

  return Object.fromEntries([
    ...listedResponses(problems, body),
    ...otherwise,
  ]) as Record<string, JsonSchema>;
}

/** Each listed status with its description; a status hapi can also answer carries the shared `Error` body beside the problem document. */
function listedResponses(
  problems: ProblemResponses,
  body: JsonSchema,
): [string, JsonSchema][] {
  const plain = new Set(problems.plain ?? []);

  return Object.entries(problems.statuses).map(([status, description]) => [
    status,
    {
      description,
      content: plain.has(Number(status)) ? { ...body, ...PLAIN_ERROR } : body,
    },
  ]);
}

function problemBody(name: string): JsonSchema {
  return {
    "application/problem+json": {
      schema: { $ref: `#/components/schemas/${name}` },
    },
  };
}
