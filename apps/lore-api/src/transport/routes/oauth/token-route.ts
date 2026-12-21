// POST /api/oauth/token (ADR-057 section 2): a client of the MCP gateway trades its one-time code, with the PKCE verifier, for an access token and a refresh token, and later trades the refresh token for new ones. Answers carry no-store; every refusal is an RFC 6749 error.

import type { HandoffContent } from "../../../work/auth/login-handoffs.js";
import { createHash } from "node:crypto";
import type { Request, ResponseToolkit, ServerRoute } from "@hapi/hapi";
import type { Pool } from "pg";
import type { z } from "zod";
import type { LoginHandoffs } from "../../../work/auth/login-handoffs.js";
import type {
  AuthorizationRequest,
  OAuthAuthorizations,
} from "../../../work/oauth/authorizations.js";
import type { GrantOutcome, OAuthGrants } from "../../../work/oauth/grants.js";
import { findClient } from "../../../work/oauth/oauth-clients.js";
import { poolOf } from "../auth/auth-deps.js";
import { zodResponse } from "../../http/zod-response.js";
import { TokenRequestBody, TokenResponseSchema } from "./oauth-schemas.js";
import { canonicalAddress, type OAuthSettings } from "./oauth-settings.js";
import { FORM_ROUTE, refused, withNoStore } from "./oauth-responses.js";
import { exchangeForGateway, TOKEN_EXCHANGE } from "./token-exchange.js";

export interface TokenDeps {
  settings: () => OAuthSettings;
  handoffs: LoginHandoffs;
  authorizations: OAuthAuthorizations;
  grants: OAuthGrants;
  getPool: () => Pool | null;
}

type TokenRequest = z.infer<typeof TokenRequestBody>;

const OPTIONS = zodResponse(FORM_ROUTE, TokenResponseSchema, {
  name: "OAuthToken",
  description:
    "Trades a one-time code or a refresh token for the person's tokens",
  errors: [400, 401, 404],
});

export function tokenRoute(deps: TokenDeps): ServerRoute {
  return {
    method: "POST",
    path: "/api/oauth/token",
    options: OPTIONS,
    handler: (request, h) => token(deps, request, h),
  };
}

async function token(deps: TokenDeps, request: Request, h: ResponseToolkit) {
  const settings = deps.settings();
  const body = TokenRequestBody.safeParse(request.payload);

  if (!body.success) {
    return refused(h, "invalid_request", "grant_type is missing");
  }

  if (body.data.grant_type === TOKEN_EXCHANGE) {
    return exchangeForGateway(deps, request, body.data, h);
  }
  const outcome = await outcomeOf(deps, body.data, settings);

  return typeof outcome === "string"
    ? refused(h, outcome)
    : answered(h, outcome);
}

type Outcome =
  | GrantOutcome
  | "invalid_request"
  | "invalid_client"
  | "unsupported_grant_type";

async function outcomeOf(
  deps: TokenDeps,
  body: TokenRequest,
  settings: OAuthSettings,
): Promise<Outcome> {
  if (!(await knownClient(deps, body.client_id))) {
    return "invalid_client";
  }

  if (!resourceOk(body.resource, settings)) {
    return "invalid_target";
  }

  return grantOf(deps, body, settings);
}

function grantOf(
  deps: TokenDeps,
  body: TokenRequest,
  settings: OAuthSettings,
): Promise<Outcome> | Outcome {
  switch (body.grant_type) {
    case "authorization_code":
      return redeemCode(deps, body, settings);
    case "refresh_token":
      return refresh(deps, body, settings);
    default:
      return "unsupported_grant_type";
  }
}

/** A public client names itself; the id must be one lore-api registered. Using it marks it, so the sweep keeps it. */
async function knownClient(
  deps: TokenDeps,
  clientId: string | undefined,
): Promise<boolean> {
  return Boolean(
    clientId && (await findClient(poolOf(deps.getPool), clientId)),
  );
}

/** RFC 8707: a client may leave the resource out; one it names must be the gateway's address. */
function resourceOk(resource: string | undefined, settings: OAuthSettings) {
  return (
    resource === undefined || canonicalAddress(resource) === settings.resource
  );
}

/** The code is taken first, so it works once whatever the rest of the request says (RFC 6749 section 4.1.2). */
async function redeemCode(
  deps: TokenDeps,
  body: TokenRequest,
  settings: OAuthSettings,
): Promise<Outcome> {
  if (!body.code || !complete(body)) {
    return "invalid_request";
  }
  const bound = await deps.authorizations.takeCode(body.code);
  const signedIn = await deps.handoffs.take(body.code, "oauth");

  if (!bound || !signedIn || !boundTo(bound, body)) {
    return "invalid_grant";
  }

  return grantFor(deps, bound, signedIn, settings);
}

/** The code was approved for one address; a gateway address changed since then gets no token from it. */
function grantFor(
  deps: TokenDeps,
  bound: AuthorizationRequest,
  signedIn: HandoffContent,
  settings: OAuthSettings,
): Outcome | Promise<Outcome> {
  return bound.resource === settings.resource
    ? deps.grants.start({
        signedIn,
        clientId: bound.clientId,
        audience: settings.resource,
      })
    : "invalid_target";
}

function complete(body: TokenRequest): boolean {
  return Boolean(body.code_verifier && body.redirect_uri);
}

/** The code answers only the client, redirect and verifier it was issued for. */
function boundTo(bound: AuthorizationRequest, body: TokenRequest): boolean {
  const challenge = createHash("sha256")
    .update(body.code_verifier ?? "")
    .digest("base64url");

  return (
    bound.clientId === body.client_id &&
    bound.redirectUri === body.redirect_uri &&
    bound.codeChallenge === challenge
  );
}

async function refresh(
  deps: TokenDeps,
  body: TokenRequest,
  settings: OAuthSettings,
): Promise<Outcome> {
  if (!body.refresh_token || !body.client_id) {
    return "invalid_request";
  }

  return deps.grants.refresh({
    refreshToken: body.refresh_token,
    clientId: body.client_id,
    audience: settings.resource,
  });
}

function answered(h: ResponseToolkit, tokens: Exclude<GrantOutcome, string>) {
  const body = {
    access_token: tokens.accessToken,
    token_type: "Bearer" as const,
    expires_in: tokens.expiresIn,
    refresh_token: tokens.refreshToken,
    scope: "offline_access" as const,
  };

  return withNoStore(h.response(body));
}
