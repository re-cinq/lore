// GET /api/auth/callback — GitHub sends the person back here. Trades the code for their GitHub token pair, checks the org, and sends them on to the UI page that asked with a one-time code whose handoff row stores the encrypted token pair outside grant_json.

import type { ServerRoute } from "@hapi/hapi";
import type { z } from "zod";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import type { UserGrant } from "@re-cinq/lore-shared/models/login-handoff.js";
import {
  MembershipPermissionRefused,
  type GithubTokenPair,
  type GithubViewer,
  type OrgRole,
} from "../../../outbound/github-user-client.js";
import {
  errorRedirect,
  redeemRedirect,
  SESSION_SCOPES,
} from "../../../work/auth/login-grant.js";
import { generationOf } from "../../../work/auth/person-access.js";
import { encryptTokenPair } from "../../../work/auth/token-cipher.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { poolOf, requireConfig, type AuthDeps } from "./auth-deps.js";
import { CallbackQuery, RedirectSchema } from "./auth-schemas.js";
import { callbackUrl, type OAuthConfig } from "./oauth-config.js";

const OPTIONS = zodResponse(
  { auth: false as const, validate: { query: zodValidate(CallbackQuery) } },
  RedirectSchema,
  {
    name: "LoginCallbackRedirect",
    status: 302,
    description:
      "Redirects to the UI page that began the sign-in, with a code to redeem or the reason it failed",
    errors: [400],
  },
);

interface GithubSession {
  tokenPair: GithubTokenPair;
  viewer: GithubViewer;
  generation: number;
}

export function callbackRoute(deps: AuthDeps): ServerRoute {
  return {
    method: "GET",
    path: "/api/auth/callback",
    options: OPTIONS,
    handler: async (request, h) => {
      const config = requireConfig(deps);
      const { code, state } = request.query as z.infer<typeof CallbackQuery>;
      const started = await deps.handoffs.take(state, "state");

      enforceTrue(started, apiError(400), "sign-in expired, start again");

      return h.redirect(
        await signInOutcome(deps, config, code, started.returnUrl),
      );
    },
  };
}

async function signInOutcome(
  deps: AuthDeps,
  config: OAuthConfig,
  code: string | undefined,
  returnUrl: string,
): Promise<string> {
  const session = code ? await githubSession(deps, config, code) : null;

  if (!session) {
    return errorRedirect(returnUrl, "github_denied");
  }
  const role = await roleIn(deps, config, session.tokenPair.accessToken);

  if (role === "install_fault") {
    return errorRedirect(returnUrl, "install_fault");
  }

  if (!role) {
    return errorRedirect(returnUrl, "not_in_org");
  }

  return storeRedeemHandoff(deps, config, session, returnUrl);
}

async function storeRedeemHandoff(
  deps: AuthDeps,
  config: OAuthConfig,
  session: GithubSession,
  returnUrl: string,
): Promise<string> {
  const grant = await grantFor(deps, session);
  const { generation } = session;
  const sealed = sealedTokens(config, session.tokenPair);

  return redeemRedirect(
    returnUrl,
    await deps.handoffs.put("redeem", {
      returnUrl,
      grant,
      generation,
      ...sealed,
    }),
  );
}

/** The sealed pair with its expiries, or nothing while no key is configured. */
function sealedTokens(config: OAuthConfig, pair: GithubTokenPair) {
  return config.tokenEncryptionKey
    ? {
        encryptedTokens: encryptTokenPair(pair, config.tokenEncryptionKey),
        ...tokenExpiries(pair),
      }
    : {};
}

/** When the access token and the refresh token lapse, counted from the exchange that gave them (FR-220, FR-221). */
function tokenExpiries(pair: GithubTokenPair) {
  const lapsesIn = (seconds: number | undefined) =>
    seconds === undefined ? null : new Date(Date.now() + seconds * 1000);

  return {
    accessTokenExpiresAt: lapsesIn(pair.expiresIn),
    refreshTokenExpiresAt: lapsesIn(pair.refreshTokenExpiresIn),
  };
}

async function githubSession(
  deps: AuthDeps,
  config: OAuthConfig,
  code: string,
): Promise<GithubSession | null> {
  const pool = poolOf(deps.getPool);
  const exchanged = await deps.github.exchangeCode({
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    code,
    redirectUri: callbackUrl(config),
  });
  const tokenPair = tokenPairOf(exchanged);
  const viewer =
    tokenPair && (await deps.github.fetchViewer(tokenPair.accessToken));

  warnRefusal(exchanged, tokenPair, viewer);

  return tokenPair && validViewer(viewer)
    ? { tokenPair, viewer, generation: await generationOf(pool, viewer.id) }
    : null;
}

/** An App with expiring user tokens answers with an access token, a positive expiry and a refresh token; anything less is refused (FR-011, FR-028, FR-026). */
function tokenPairOf(exchanged: unknown): GithubTokenPair | null {
  const candidate = (exchanged ?? {}) as Record<string, unknown>;

  return isNonEmptyString(candidate.accessToken) &&
    isPositive(candidate.expiresIn) &&
    isNonEmptyString(candidate.refreshToken)
    ? (exchanged as GithubTokenPair)
    : null;
}

/** One log line naming why GitHub's answer refuses the sign-in; never a token. */
function warnRefusal(
  exchanged: unknown,
  tokenPair: GithubTokenPair | null,
  viewer: unknown,
): void {
  if (exchanged && !tokenPair) {
    console.warn(
      `[auth] sign-in refused: GitHub's token answer lacks ${missingTokenFields(exchanged).join(", ")}`,
    );

    return;
  }

  if (tokenPair && !validViewer(viewer)) {
    console.warn(
      "[auth] sign-in refused: GitHub named no person with a numeric id",
    );
  }
}

function missingTokenFields(exchanged: unknown): string[] {
  const candidate = (exchanged ?? {}) as Record<string, unknown>;

  return [
    isNonEmptyString(candidate.accessToken) ? null : "access token",
    isPositive(candidate.expiresIn) ? null : "expiry",
    isNonEmptyString(candidate.refreshToken) ? null : "refresh token",
  ].filter((field): field is string => field !== null);
}

function isPositive(value: unknown): boolean {
  return typeof value === "number" && value > 0;
}

function validViewer(viewer: unknown): viewer is GithubViewer {
  if (!viewer || typeof viewer !== "object") {
    return false;
  }

  const { id, login } = viewer as { id?: unknown; login?: unknown };

  return isNonEmptyString(login) && Number.isSafeInteger(id) && Number(id) > 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** Only an active member of a connected org is admitted, with their role in the first one they belong to; with no org configured nobody is (FR-012, FR-579). */
async function roleIn(
  deps: AuthDeps,
  config: OAuthConfig,
  token: string,
): Promise<OrgRole | "install_fault" | null> {
  let outcome: "install_fault" | null = null;

  for (const org of configuredOrgs(config)) {
    const answer = await orgRoleOrFault(deps, token, org);

    if (answer === "admin" || answer === "member") {
      return answer;
    }
    outcome = answer ?? outcome;
  }

  return outcome;
}

function configuredOrgs(config: OAuthConfig): string[] {
  if (config.orgs) {
    return config.orgs;
  }

  return config.org ? [config.org] : [];
}

async function orgRoleOrFault(
  deps: AuthDeps,
  token: string,
  org: string,
): Promise<OrgRole | "install_fault" | null> {
  try {
    return await deps.github.fetchOrgRole(token, org);
  } catch (err) {
    if (err instanceof MembershipPermissionRefused) {
      return "install_fault";
    }
    throw err;
  }
}

async function grantFor(
  deps: AuthDeps,
  { tokenPair, viewer }: GithubSession,
): Promise<UserGrant> {
  const repos = await deps.github.fetchUserRepos(tokenPair.accessToken);

  return {
    githubId: viewer.id,
    login: viewer.login,
    name: viewer.name ?? viewer.login,
    avatarUrl: viewer.avatar_url,
    scopes: SESSION_SCOPES,
    repos: repos.map((repo) => repo.full_name),
    repoIds: repos.flatMap((repo) =>
      repo.id === undefined ? [] : [String(repo.id)],
    ),
  };
}
