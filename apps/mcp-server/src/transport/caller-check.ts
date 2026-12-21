import type { IncomingMessage } from "node:http";
import { extractBearer } from "@re-cinq/lore-shared/http/bearer.js";
import { verifyGatewayToken } from "@re-cinq/lore-shared/http/gateway-token.js";
import { secretEquals } from "@re-cinq/lore-shared/lib/secret-equals.js";
import type { PersonExchangeFn } from "./person-exchange.js";

export type CallerKind = "static" | "gateway" | "person";

/** Which credential let the caller in (the shared static token, or a gateway token the floor signed), else the fixed reason it is refused. */
export type CallerCheck =
  | { refused: string }
  | { caller: "static" }
  | { caller: "gateway"; scopes: string[] }
  | { caller: "person"; bearer: string };

export type CallerCheckFn = (req: IncomingMessage) => Promise<CallerCheck>;

/** The per-request check of /mcp's bearer. The static token (full mode only; agent mode passes none, FR-046) passes first and without a JWKS read. Any other bearer is a gateway token where a floor is named; where none is, a person's OAuth token that lore-api exchanges when people may sign in (ADR-057), and refused otherwise. */
export function callerCheck(
  floorApiUrl: string | undefined,
  authToken: string,
  exchange?: PersonExchangeFn,
): CallerCheckFn {
  return async (req) => {
    const bearer = extractBearer(req.headers.authorization) ?? "";

    if (authToken && secretEquals(bearer, authToken)) {
      return { caller: "static" };
    }

    return floorApiUrl
      ? gatewayTokenCheck(bearer, floorApiUrl)
      : personCheck(bearer, exchange);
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

/** lore-api refuses a token issued for another address, an expired one, or one of an ended sign-in; the gateway then asks the client to sign in again. */
async function personCheck(
  bearer: string,
  exchange: PersonExchangeFn | undefined,
): Promise<CallerCheck> {
  const exchanged =
    bearer && exchange ? await exchange(bearer).catch(() => null) : null;

  return exchanged
    ? { caller: "person", bearer: exchanged }
    : { refused: "Unauthorized" };
}
