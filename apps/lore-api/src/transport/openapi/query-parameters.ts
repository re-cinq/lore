import type { ServerRoute } from "@hapi/hapi";
import { getZodSchema } from "../http/zod-validate.js";
import {
  optionsOf,
  toRequestSchema,
  type JsonSchema,
} from "./operation-responses.js";

/** One `in: path` parameter per `{name}` of the route's path, typed by its zod params schema where it names one (an enum stays an enum) and a string otherwise; a `{name?}` or `{name*}` marks the operation as having an optional trailing segment. */
export function pathParameters(route: ServerRoute): {
  params: JsonSchema[];
  hasOptional: boolean;
} {
  const { properties = {} } = validatedProperties(route, "params");
  const segments = [...route.path.matchAll(/\{(\w+)([?*]?)\}/g)];

  return {
    params: segments.map(([, name]) => ({
      name,
      in: "path",
      required: true,
      schema: properties[name] ?? { type: "string" },
    })),
    hasOptional: segments.some(([, , marker]) => marker !== ""),
  };
}

/** One `in: query` parameter per property of the route's zod query schema, so a generated client types the query a route reads. */
export function queryParameters(route: ServerRoute): JsonSchema[] {
  const { properties = {}, required = [] } = validatedProperties(
    route,
    "query",
  );

  return Object.entries(properties).map(([name, property]) => ({
    name,
    in: "query",
    required: required.includes(name),
    schema: property,
  }));
}

type Validated = "query" | "params";

/** The JSON schema of each property the route's zod `query` or `params` schema declares, and which of them it requires. */
function validatedProperties(route: ServerRoute, part: Validated) {
  const validate = optionsOf(route).validate as
    Partial<Record<Validated, unknown>> | undefined;
  const schema = getZodSchema(validate?.[part]);

  return (schema ? toRequestSchema(schema) : {}) as {
    properties?: Record<string, JsonSchema>;
    required?: string[];
  };
}
