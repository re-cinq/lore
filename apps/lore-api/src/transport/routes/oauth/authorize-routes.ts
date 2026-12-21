// GET/POST /api/oauth/authorize (ADR-057 section 5): a client of the MCP gateway sends the person here; lore-api checks the request, shows the consent page, and on approval starts the existing GitHub sign-in. A browser cookie binds the request to the browser that saw the page.

import type { Request, ResponseToolkit, ServerRoute } from "@hapi/hapi";
import type { Pool } from "pg";
import { z } from "zod";
import { authorizeUrl } from "../../../work/auth/login-grant.js";
import type { LoginHandoffs } from "../../../work/auth/login-handoffs.js";
import {
  findClient,
  type KnownClient,
} from "../../../work/oauth/oauth-clients.js";
import { redirectMatches } from "../../../work/oauth/redirects.js";
import type {
  AuthorizationRequest,
  OAuthAuthorizations,
} from "../../../work/oauth/authorizations.js";
import { poolOf } from "../auth/auth-deps.js";
import { callbackUrl, type OAuthConfig } from "../auth/oauth-config.js";
import { CONSENT_HEADERS, consentPage } from "./consent-page.js";
import { ConsentAnswer } from "./oauth-schemas.js";
import { requestCookie, requestIdCookie } from "./request-cookie.js";
import { canonicalAddress, type OAuthSettings } from "./oauth-settings.js";
import {
  backToClient,
  htmlOptions,
  formRedirectOptions,
  githubReturnUrl,
  stopped,
  withHeaders,
  withParams,
} from "./oauth-responses.js";

export interface AuthorizeDeps {
  settings: () => OAuthSettings;
  config: () => OAuthConfig | null;
  handoffs: LoginHandoffs;
  authorizations: OAuthAuthorizations;
  getPool: () => Pool | null;
}

const AuthorizeQuery = z.object({
  client_id: z.string().optional(),
  redirect_uri: z.string().optional(),
  response_type: z.string().optional(),
  code_challenge: z.string().optional(),
  code_challenge_method: z.string().optional(),
  resource: z.string().optional(),
  state: z.string().optional(),
});

type AuthorizeQuery = z.infer<typeof AuthorizeQuery>;

const CONSENT_PAGE = htmlOptions(
  "OAuthConsentPage",
  "The consent page of a client's sign-in",
);
const CONSENT_ANSWER = formRedirectOptions(
  "OAuthConsentAnswer",
  "Sends an approved sign-in to GitHub, a declined one back to the client",
);

export function authorizeRoutes(deps: AuthorizeDeps): ServerRoute[] {
  return [
    {
      method: "GET",
      path: "/api/oauth/authorize",
      options: CONSENT_PAGE,
      handler: (request, h) => showConsent(deps, request, h),
    },
    {
      method: "POST",
      path: "/api/oauth/authorize",
      options: CONSENT_ANSWER,
      handler: (request, h) => answerConsent(deps, request, h),
    },
  ];
}

async function showConsent(
  deps: AuthorizeDeps,
  request: Request,
  h: ResponseToolkit,
) {
  const settings = deps.settings();
  const parsed = AuthorizeQuery.safeParse(request.query);

  if (!parsed.success) {
    return stopped(h, "This sign-in link is not complete.");
  }
  const query = parsed.data;
  const client = await clientOf(deps, query.client_id);

  return client
    ? checkedRequest(deps, h, { settings, query, client })
    : stopped(h, "Lore does not know this app.");
}

interface KnownRequest {
  settings: OAuthSettings;
  query: AuthorizeQuery;
  client: KnownClient;
}

/** Stops on a redirect the client did not register, sends any other fault to the client, and otherwise shows the consent page. */
async function checkedRequest(
  deps: AuthorizeDeps,
  h: ResponseToolkit,
  { settings, query, client }: KnownRequest,
) {
  const redirectUri = query.redirect_uri ?? "";
  const pageFault = pageFaultOf(deps, client.redirectUris, redirectUri);

  if (pageFault) {
    return stopped(h, pageFault);
  }
  const fault = requestFault(query, settings);

  return fault
    ? h.redirect(withParams(redirectUri, { error: fault, state: query.state }))
    : consent(deps, h, client.name, requestOf(query, settings));
}

async function consent(
  deps: AuthorizeDeps,
  h: ResponseToolkit,
  clientName: string,
  request: AuthorizationRequest,
) {
  const settings = deps.settings();
  const requestId = await deps.authorizations.open(request);
  const { redirectUri } = request;
  const page = consentPage({
    clientName,
    redirectUri,
    install: settings.issuer,
    requestId,
  });

  return withHeaders(h.response(page), CONSENT_HEADERS).header(
    "Set-Cookie",
    requestIdCookie(settings, requestId),
  );
}

async function clientOf(deps: AuthorizeDeps, clientId: string | undefined) {
  return clientId ? findClient(poolOf(deps.getPool), clientId) : undefined;
}

/** A fault the client must not be told through its redirect: a redirect it did not register (RFC 6749 section 4.1.2.1), or no GitHub sign-in to run. */
function pageFaultOf(
  deps: AuthorizeDeps,
  registered: string[],
  redirectUri: string,
): string | undefined {
  if (!redirectMatches(registered, redirectUri)) {
    return "The app named an address Lore does not send sign-ins to.";
  }

  return deps.config()
    ? undefined
    : "GitHub sign-in is not set up on this Lore.";
}

/** The OAuth error of a request lore-api can answer through the client's redirect, or undefined. */
function requestFault(
  query: AuthorizeQuery,
  settings: OAuthSettings,
): string | undefined {
  if (query.response_type !== "code") {
    return "unsupported_response_type";
  }

  if (!pkceOk(query)) {
    return "invalid_request";
  }

  return canonicalAddress(query.resource) === settings.resource
    ? undefined
    : "invalid_target";
}

// RFC 7636 section 4.2: S256 only, and a challenge of 43 base64url characters.
function pkceOk(query: AuthorizeQuery): boolean {
  return (
    query.code_challenge_method === "S256" &&
    /^[A-Za-z0-9_-]{43}$/.test(query.code_challenge ?? "")
  );
}

function requestOf(
  query: AuthorizeQuery,
  settings: OAuthSettings,
): AuthorizationRequest {
  return {
    clientId: query.client_id ?? "",
    redirectUri: query.redirect_uri ?? "",
    codeChallenge: query.code_challenge ?? "",
    resource: settings.resource,
    clientState: query.state ?? null,
  };
}

async function answerConsent(
  deps: AuthorizeDeps,
  request: Request,
  h: ResponseToolkit,
) {
  const answer = ConsentAnswer.safeParse(request.payload);
  const fromThisBrowser =
    answer.success &&
    requestCookie(request, deps.settings()) === answer.data.request;

  if (!fromThisBrowser) {
    return stopped(h, "This page was not opened here, or it is out of date.");
  }
  const { request: requestId, decision } = answer.data;

  return decision === "deny"
    ? declined(deps, h, requestId)
    : approved(deps, h, requestId);
}

async function declined(
  deps: AuthorizeDeps,
  h: ResponseToolkit,
  requestId: string,
) {
  const declinedRequest = await deps.authorizations.decline(requestId);

  return declinedRequest
    ? backToClient(h, deps.settings(), declinedRequest, {
        error: "access_denied",
      })
    : stopped(h, "This sign-in has ended.");
}

async function approved(
  deps: AuthorizeDeps,
  h: ResponseToolkit,
  requestId: string,
) {
  const config = deps.config();
  const approvedRequest =
    config && (await deps.authorizations.approve(requestId));

  if (!approvedRequest) {
    return stopped(h, "This sign-in has ended.");
  }
  const returnUrl = githubReturnUrl(deps.settings().issuer, requestId);
  const state = await deps.handoffs.put("state", { returnUrl, grant: null });
  const redirectUri = callbackUrl(config);

  return h.redirect(
    authorizeUrl({ clientId: config.clientId, redirectUri, state }),
  );
}
