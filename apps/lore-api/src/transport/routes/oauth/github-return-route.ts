// GET /api/oauth/github-return (ADR-057 section 5): the existing GitHub callback sends the person here with its redeem code, or with the reason the sign-in failed. lore-api moves the signed-in person to a handoff only the token endpoint takes, binds its code to the request, and sends the client the code.

import type { Request, ResponseToolkit, ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import type { HandoffContent } from "../../../work/auth/login-handoffs.js";
import type { AuthorizeDeps } from "./authorize-routes.js";
import { requestCookie } from "./request-cookie.js";
import {
  backToClient,
  githubReturnUrl,
  redirectOptions,
  stopped,
} from "./oauth-responses.js";

const GithubReturnQuery = z.object({
  request: z.string().min(1),
  code: z.string().min(1).optional(),
  auth_error: z.string().optional(),
});

const OPTIONS = redirectOptions(
  "OAuthGithubReturn",
  "Sends the client its one-time code, or the reason the sign-in failed",
);

export function githubReturnRoute(deps: AuthorizeDeps): ServerRoute {
  return {
    method: "GET",
    path: "/api/oauth/github-return",
    options: OPTIONS,
    handler: (request, h) => finishSignIn(deps, request, h),
  };
}

async function finishSignIn(
  deps: AuthorizeDeps,
  request: Request,
  h: ResponseToolkit,
) {
  const query = GithubReturnQuery.safeParse(request.query);

  if (
    !query.success ||
    requestCookie(request, deps.settings()) !== query.data.request
  ) {
    return stopped(h, "This sign-in was not started in this browser.");
  }
  const { request: requestId, code } = query.data;
  const signedIn = code ? await deps.handoffs.take(code, "redeem") : null;

  return signedIn
    ? issueCode(deps, h, requestId, signedIn)
    : refuseSignIn(deps, h, requestId, query.data.auth_error);
}

async function issueCode(
  deps: AuthorizeDeps,
  h: ResponseToolkit,
  requestId: string,
  signedIn: HandoffContent,
) {
  // A sign-in GitHub returned for another request, or for the web UI, carries another address and is not this request's.
  if (signedIn.returnUrl !== expectedReturn(deps, requestId)) {
    return stopped(h, "This sign-in was not started in this browser.");
  }
  const code = await deps.handoffs.put("oauth", signedIn);
  const bound = await deps.authorizations.bindCode(requestId, code);

  return bound
    ? backToClient(h, deps.settings(), bound, { code })
    : stopped(h, "This sign-in has ended.");
}

function expectedReturn(deps: AuthorizeDeps, requestId: string): string {
  return githubReturnUrl(deps.settings().issuer, requestId);
}

/** not_in_org and every other failed sign-in reach the client as access_denied, with Lore's reason as the description. */
async function refuseSignIn(
  deps: AuthorizeDeps,
  h: ResponseToolkit,
  requestId: string,
  reason: string | undefined,
) {
  const dropped = await deps.authorizations.drop(requestId);

  return dropped
    ? backToClient(h, deps.settings(), dropped, {
        error: "access_denied",
        error_description: reason ?? "sign_in_failed",
      })
    : stopped(h, "This sign-in has ended.");
}
