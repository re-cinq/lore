// The gateway's own token: LORE_GATEWAY_TOKEN as a token kind of its own (FR-523), accepted only on the routes the lore-mcp gateway calls outside any caller's request (FR-524) and refused on every other (FR-525). It is not the gateway token of a visit (gateway-principal.ts), which the floor signs and the gateway forwards.

import { secretEquals } from "@re-cinq/lore-shared/lib/secret-equals.js";
import type { Principal, TokenScope } from "./auth.js";

/** What the two routes of the list declare; neither asks for `admin`, so the token holds none. */
export const GATEWAY_OWN_SCOPES: TokenScope[] = ["read", "write"];

/** The skills registry's reads of the org's catalogue, whole and one skill by name, and the gateway's report of its build at start. */
export const GATEWAY_OWN_ROUTES: ReadonlySet<string> = new Set([
  "GET /api/skill-definitions",
  "GET /api/skill-definitions/{name}",
  "POST /api/service-versions",
]);

/** True when the presented bearer is the configured LORE_GATEWAY_TOKEN (constant time; false while none is configured). */
export function isGatewayOwnToken(bearerToken: string): boolean {
  const configured = process.env.LORE_GATEWAY_TOKEN;

  return Boolean(configured) && secretEquals(bearerToken, configured as string);
}

/** True when the gateway's own token may reach the route with this method and path template. */
export function gatewayOwnMayReach(method: string, routePath: string): boolean {
  return GATEWAY_OWN_ROUTES.has(`${method.toUpperCase()} ${routePath}`);
}

/** The principal of the gateway's own token, or null for any other bearer. */
export function gatewayOwnPrincipal(bearerToken: string): Principal | null {
  if (!isGatewayOwnToken(bearerToken)) {
    return null;
  }

  return {
    scopes: GATEWAY_OWN_SCOPES,
    user: null,
    tokenHash: null,
    gatewayOwn: true,
  };
}
