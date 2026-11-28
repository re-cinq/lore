import type { IncomingMessage } from "node:http";
import { extractBearer } from "@re-cinq/lore-shared/http/bearer.js";
import { verifyGatewayToken } from "@re-cinq/lore-shared/http/gateway-token.js";
import { secretEquals } from "@re-cinq/lore-shared/lib/secret-equals.js";

export type CallerKind = "static" | "gateway";

/** Which credential let the caller in (the shared static token, or a gateway token the floor signed), else the fixed reason it is refused. */
export type CallerCheck =
  | { refused: string }
  | { caller: "static" }
  | { caller: "gateway"; scopes: string[] };

export type CallerCheckFn = (req: IncomingMessage) => Promise<CallerCheck>;

/** The per-request check of /mcp's bearer. The static token (full mode only; agent mode passes none, FR-046) passes first and without a JWKS read. Any other bearer is a gateway token where a floor is named, and refused where none is. */
export function callerCheck(
  floorApiUrl: string | undefined,
  authToken: string,
): CallerCheckFn {
  return async (req) => {
    const bearer = extractBearer(req.headers.authorization) ?? "";

    if (authToken && secretEquals(bearer, authToken)) {
      return { caller: "static" };
    }

    return floorApiUrl
      ? gatewayTokenCheck(bearer, floorApiUrl)
      : { refused: "Unauthorized" };
  };
}

async function gatewayTokenCheck(
  bearer: string,
  floorApiUrl: string,
): Promise<CallerCheck> {
  const result = await verifyGatewayToken(bearer, { floorApiUrl });

  if (!result.ok) {
    return { refused: result.reason };
  }
  const { scope } = result.claims;

  return { caller: "gateway", scopes: scope.split(/\s+/) };
}
