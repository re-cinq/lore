// What the sign-in routes of the MCP gateway answer with (ADR-057 section 5): a redirect to the client with its parameters, or a page for a fault the client must not be told.

import type { ResponseToolkit } from "@hapi/hapi";
import { z } from "zod";
import type { AuthorizationRequest } from "../../../work/oauth/authorizations.js";
import { RedirectSchema } from "../auth/auth-schemas.js";
import { zodResponse } from "../../http/zod-response.js";
import { CONSENT_HEADERS, errorPage } from "./consent-page.js";
import { clearedCookie } from "./request-cookie.js";
import type { OAuthSettings } from "./oauth-settings.js";

export const htmlOptions = (name: string, description: string) =>
  zodResponse({ auth: false as const }, z.string(), {
    name,
    description,
    contentType: "text/html",
    errors: [400, 404],
  });

/** RFC 6749 has a browser form and a client post forms: these routes parse the body as a form, whatever the server's JSON default (ADR-034) says. */
export const FORM_ROUTE = {
  auth: false as const,
  payload: { override: "application/x-www-form-urlencoded" },
};

/** Where the GitHub callback sends the person of this request back to; the sign-in it hands over carries the same address, which is how a return is known to belong to the request (ADR-057 section 5). */
export function githubReturnUrl(issuer: string, requestId: string): string {
  return `${issuer}/api/oauth/github-return?request=${encodeURIComponent(requestId)}`;
}

/** A redirect answer for a route that takes a form. */
export const formRedirectOptions = (name: string, description: string) =>
  zodResponse(FORM_ROUTE, RedirectSchema, {
    name,
    status: 302,
    description,
    errors: [400, 404],
  });

export const redirectOptions = (name: string, description: string) =>
  zodResponse({ auth: false as const }, RedirectSchema, {
    name,
    status: 302,
    description,
    errors: [400, 404],
  });

/** Sends the person back to the client with the answer and the client's state, and removes the request cookie. */
export function backToClient(
  h: ResponseToolkit,
  settings: OAuthSettings,
  request: AuthorizationRequest,
  params: Record<string, string>,
) {
  const target = withParams(request.redirectUri, {
    ...params,
    state: request.clientState ?? undefined,
  });

  return h.redirect(target).header("Set-Cookie", clearedCookie(settings));
}

export function withParams(
  uri: string,
  params: Record<string, string | undefined>,
): string {
  const url = new URL(uri);

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      url.searchParams.set(key, value);
    }
  }

  return url.toString();
}

/** A 400 page that says why the sign-in cannot go on. */
export function stopped(h: ResponseToolkit, message: string) {
  return withHeaders(h.response(errorPage(message)), CONSENT_HEADERS).code(400);
}

export function withHeaders<
  T extends { header: (name: string, value: string) => T },
>(response: T, headers: Record<string, string>): T {
  return Object.entries(headers).reduce(
    (current, [name, value]) => current.header(name, value),
    response,
  );
}

const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };

/** RFC 6749 section 5.2: 401 for an unknown client, 400 for every other refusal. */
export function refused(
  h: ResponseToolkit,
  error: string,
  description?: string,
) {
  const status = error === "invalid_client" ? 401 : 400;
  const body = description
    ? { error, error_description: description }
    : { error };

  return withNoStore(h.response(body).code(status));
}

export function withNoStore<
  T extends { header: (name: string, value: string) => T },
>(response: T): T {
  return Object.entries(NO_STORE).reduce(
    (current, [name, value]) => current.header(name, value),
    response,
  );
}
