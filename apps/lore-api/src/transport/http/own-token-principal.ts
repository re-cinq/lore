import type { Principal } from "./auth.js";

/** The principal where its token is the caller's own; null for the token the people gateway got for a person. That token is held to a list of routes by the bearer strategy (specs/mcp-gateway-sign-in FR-056), so the live socket, which authenticates outside the strategy, does not serve it at all (FR-058). */
export function ownTokenPrincipal(
  principal: Principal | null | undefined,
): Principal | null {
  return principal && !principal.peopleGateway ? principal : null;
}
