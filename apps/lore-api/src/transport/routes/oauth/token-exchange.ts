// The token exchange of ADR-057 section 3 (RFC 8693): the MCP gateway, with its own LORE_GATEWAY_TOKEN, trades the access token a person's client sent it for a lore-api token of that person. Only a token issued for the gateway's address is taken, so the exchange is the gateway's audience check.

import type { Request, ResponseToolkit } from "@hapi/hapi";
import type { z } from "zod";
import { extractBearer } from "@re-cinq/lore-shared/http/bearer.js";
import { isGatewayOwnToken } from "../../http/gateway-own-token.js";
import type { TokenRequestBody } from "./oauth-schemas.js";
import { refused, withNoStore } from "./oauth-responses.js";
import type { TokenDeps } from "./token-route.js";

export const TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange";
const ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";

type TokenRequest = z.infer<typeof TokenRequestBody>;

export async function exchangeForGateway(
  deps: TokenDeps,
  request: Request,
  body: TokenRequest,
  h: ResponseToolkit,
) {
  const bearer = extractBearer(request.headers.authorization) ?? "";

  if (!isGatewayOwnToken(bearer)) {
    return refused(h, "invalid_client");
  }

  if (!body.subject_token || body.subject_token_type !== ACCESS_TOKEN_TYPE) {
    return refused(h, "invalid_request");
  }

  return exchanged(deps, body.subject_token, h);
}

async function exchanged(
  deps: TokenDeps,
  subjectToken: string,
  h: ResponseToolkit,
) {
  const audience = deps.settings().resource;
  const outcome = await deps.grants.exchange({ subjectToken, audience });

  if (typeof outcome === "string") {
    return refused(h, outcome);
  }

  return withNoStore(
    h.response({
      access_token: outcome.accessToken,
      issued_token_type: ACCESS_TOKEN_TYPE,
      token_type: "Bearer",
      expires_in: outcome.expiresIn,
    }),
  );
}
