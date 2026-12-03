/** The security an operation requires: a Lore API token, nothing for a public route, or the bearer of its own a route declares (`ownBearer` on `zodResponse`). */

import type { ServerRoute } from "@hapi/hapi";
import { getResponseMeta, type OwnBearer } from "../http/zod-response.js";
import { optionsOf, type JsonSchema } from "./operation-responses.js";

/** A route that checks a bearer of its own requires that scheme; any other `auth: false` route is public, and the rest take a Lore API token. */
export function operationSecurity(
  route: ServerRoute,
): Record<string, string[]>[] {
  const ownBearer = getResponseMeta(optionsOf(route).plugins)?.ownBearer;

  if (ownBearer) {
    return [{ [ownBearer.scheme]: [] }];
  }

  return optionsOf(route).auth === false ? [] : [{ bearerAuth: [] }];
}

/** The security schemes of the routes that check a bearer of their own. */
export function ownBearerSchemes(
  routes: ServerRoute[],
): Record<string, JsonSchema> {
  return Object.fromEntries(
    routes.flatMap((route) => {
      const ownBearer = getResponseMeta(optionsOf(route).plugins)?.ownBearer;

      return ownBearer ? [[ownBearer.scheme, schemeOf(ownBearer)]] : [];
    }),
  );
}

function schemeOf({ description }: OwnBearer): JsonSchema {
  return { type: "http", scheme: "bearer", description };
}
