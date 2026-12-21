// Who a gateway lets through /mcp, by its mode (ADR-057, specs/visit-gateway-token FR-046), and the refusal to start one nobody could pass.
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { GatewayMode } from "./build-mcp-server.js";
import type { SignInAddresses } from "./protected-resource.js";

/** Agent mode admits only EdDSA gateway tokens, the static bearer refused (specs/visit-gateway-token FR-046); people mode only people who sign in (ADR-057); full mode the static token and people. */
export function admittedBy(opts: {
  serverMode?: GatewayMode;
  authToken?: string;
  floorApiUrl?: string;
}): {
  authToken: string;
  floorApiUrl: string | undefined;
} {
  const mode = opts.serverMode ?? "full";

  return {
    authToken: mode === "full" ? (opts.authToken ?? "") : "",
    floorApiUrl: mode === "agent" ? opts.floorApiUrl : undefined,
  };
}

/** A gateway nobody could pass does not start: people mode needs its sign-in addresses, the others a token. */
export function requireADoor(
  mode: GatewayMode | undefined,
  credential: string | undefined,
  signIn: SignInAddresses | undefined,
): void {
  if (mode === "people") {
    enforceTrue(
      signIn,
      Error,
      "LORE_MCP_SERVER_MODE=people needs LORE_MCP_PUBLIC_URL and LORE_API_PUBLIC_URL: it admits only people who sign in",
    );

    return;
  }

  enforceTrue(
    credential,
    Error,
    "LORE_MCP_AUTH_TOKEN must be set to run the MCP HTTP gateway",
  );
}
