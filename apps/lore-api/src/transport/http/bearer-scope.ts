import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
/** Bearer-token scope auth as a hapi scheme + strategy (ADR-033). */

import Boom from "@hapi/boom";
import { apiError, rethrowBoom } from "@re-cinq/lore-shared/http/api-error.js";
import type {
  Server,
  ServerAuthScheme,
  RouteOptions,
  Request,
  ResponseToolkit,
} from "@hapi/hapi";
import type { Pool } from "pg";
import {
  recordRefusedRequest,
  type RefusalReason,
} from "@re-cinq/lore-shared/otel/metrics.js";
import {
  resolvePrincipal,
  resolvePrincipalUnrecorded,
  type CiIdentity,
  type Principal,
  type TokenScope,
  type UserIdentity,
} from "./auth.js";
import { READINESS_PATH } from "./shared-token-use.js";
import { gatewayMayReach, type GatewayVisit } from "./gateway-principal.js";
import { peopleGatewayMayReach } from "@re-cinq/lore-shared/http/people-gateway-routes.js";
import { repoDeclarationOf } from "./repo-declaration.js";
import { stationMayReach } from "./station-token.js";
import { gatewayOwnMayReach } from "./gateway-own-token.js";

const STRATEGY = "bearer-scope";

/** Guard a native route with the bearer-scope strategy and a required scope. */
export function bearerScope(
  scope: TokenScope,
): Pick<RouteOptions, "auth" | "plugins"> {
  return { auth: STRATEGY, plugins: { [STRATEGY]: { scope } } };
}

// `apiError` owns the error envelope format to prevent drift between auth/zod/routes.
const denied =
  (statusCode: 401 | 403, reason: RefusalReason) =>
  (error: string): Boom.Boom => {
    recordRefusedRequest(reason);

    return apiError(statusCode)(error);
  };

async function authenticateBearer(
  request: Request,
  h: ResponseToolkit,
  pool: Pool | null,
) {
  const bearer = bearerOf(request);

  enforceTrue(bearer, denied(401, "missing_token"), "unauthorized");

  const principal = await principalFor(request, pool, bearer);

  enforceTrue(principal, denied(401, "invalid_token"), "invalid token");

  enforceAuthorization(request, principal);

  return h.authenticated({ credentials: credentialsOf(principal) });
}

// A CI identity token is authorized by its route allowlist, not by a scope.
function enforceAuthorization(request: Request, principal: Principal): void {
  if (principal.ciIdentity) {
    enforceCiIdentityRoute(request, principal.ciIdentity);

    return;
  }

  enforceAllowedRoute(request, principal);

  if (!personOnRepoRoute(request, principal)) {
    enforceRouteScope(request, principal.scopes);
  }
}

function enforceAllowedRoute(request: Request, principal: Principal): void {
  if (principal.gateway) {
    enforceTrue(
      gatewayMayReach(request.route.method, request.route.path),
      denied(403, "insufficient_scope"),
      "gateway token not allowed on this route",
    );
  }

  if (principal.stations) {
    enforceTrue(
      stationMayReach(request.route.method, request.route.path),
      denied(403, "insufficient_scope"),
      "stations token not allowed on this route",
    );
  }
  enforceGatewayOwnRoute(request, principal);
  enforcePeopleGatewayRoute(request, principal);
}

function enforcePeopleGatewayRoute(
  request: Request,
  principal: Principal,
): void {
  enforceTrue(
    !principal.peopleGateway ||
      peopleGatewayMayReach(request.route.method, request.route.path),
    denied(403, "insufficient_scope"),
    "a person's gateway token not allowed on this route",
  );
}

function enforceGatewayOwnRoute(request: Request, principal: Principal): void {
  enforceTrue(
    !principal.gatewayOwn ||
      gatewayOwnMayReach(request.route.method, request.route.path),
    denied(403, "insufficient_scope"),
    "the gateway's own token not allowed on this route",
  );
}

// GitHub decides for a person on a repository route (FR-035); a spanning route names none, so scope applies.
function personOnRepoRoute(request: Request, principal: Principal): boolean {
  if (principal.user === null) {
    return false;
  }
  const declared = repoDeclarationOf(request);

  return Boolean(declared && declared.source.from !== "spans");
}

function credentialsOf(principal: Principal) {
  return {
    scope: principal.scopes,
    user: principal.user ?? undefined,
    ...mintedCredentials(principal),
    app: {
      tokenHash: principal.tokenHash,
      ciIdentity: principal.ciIdentity ?? null,
      gateway: principal.gateway ?? null,
      sharedTokenUseId: principal.sharedTokenUseId ?? null,
      stations: principal.stations === true,
      peopleGateway: principal.peopleGateway === true,
    },
  };
}

function mintedCredentials({ minted, tokenName }: Principal) {
  return { ...(minted && { minted: true }), ...(tokenName && { tokenName }) };
}

// The routes a CI identity token or a repository's stored CI token may reach (a stored token has no ref, so FR-314 admits it on all of them): ingest and the build lore-api runs only from the default branch (FR-156, FR-157, FR-734), checks and the covering-tests read from any ref (FR-287, FR-536); every other route is refused.
const CI_ROUTE_REFS: Partial<Record<string, "default" | "any">> = {
  "POST /api/repos/{owner}/{repo}/ingest": "default",
  "GET /api/repos/{owner}/{repo}/ingest-state": "default",
  "POST /api/ingest": "default",
  "GET /api/version": "default",
  "POST /api/repos/{owner}/{repo}/impact": "any",
  "GET /api/repos/{owner}/{repo}/impact/base": "any",
  "POST /api/spec-links/parse": "any",
  "POST /api/repos/{owner}/{repo}/trace/tests-covering": "any",
};

function enforceCiIdentityRoute(
  request: Request,
  ciIdentity: CiIdentity,
): void {
  const { method, path } = request.route;
  const refs = CI_ROUTE_REFS[`${method.toUpperCase()} ${path}`];

  enforceTrue(
    refs === "any" ||
      (refs !== undefined && ciIdentity.stored === true) ||
      (refs === "default" &&
        ciIdentity.ref === `refs/heads/${ciIdentity.defaultBranch}`),
    denied(403, "insufficient_scope"),
    "identity token not allowed on this route",
  );
}

interface HeldApp {
  tokenHash: string | null;
  ciIdentity?: CiIdentity | null;
  gateway?: GatewayVisit | null;
  sharedTokenUseId?: number | null;
  stations?: boolean;
  peopleGateway?: boolean;
}

/** The principal an authenticated request carries; read it only in a route guarded by `bearerScope`. */
export function principalOf(request: Request): Principal {
  return principalOfCredentials(request.auth.credentials);
}

/** The principal behind this strategy's credentials, as a route carries them or as `server.auth.test` answers them. */
export function principalOfCredentials(
  credentials: Request["auth"]["credentials"],
): Principal {
  const { scope, user, app, minted, tokenName } = credentials;

  return {
    scopes: (scope ?? []) as TokenScope[],
    user: (user as UserIdentity | undefined) ?? null,
    ...heldAppOf(app),
    ...(minted === true && { minted: true as const }),
    ...(typeof tokenName === "string" && { tokenName }),
  };
}

function heldAppOf(app: unknown): Required<HeldApp> {
  const held = (app ?? { tokenHash: null }) as HeldApp;

  return {
    tokenHash: held.tokenHash,
    ciIdentity: held.ciIdentity ?? null,
    gateway: held.gateway ?? null,
    sharedTokenUseId: held.sharedTokenUseId ?? null,
    stations: held.stations === true,
    peopleGateway: held.peopleGateway === true,
  };
}

async function principalFor(
  request: Request,
  pool: Pool | null,
  bearer: string,
): Promise<Principal | null> {
  try {
    return asksReadiness(request)
      ? await resolvePrincipalUnrecorded(pool, bearer)
      : await resolvePrincipal(pool, bearer, userAgentOf(request));
  } catch (err) {
    rethrowBoom(err);
    request.log(["error", "db"], err as Error);
    throw apiError(503)("database unavailable");
  }
}

/** The readiness question is asked about the shared token; counted as a use of it, the question would start the quiet period again each time it is asked. Every other route records the use. */
function asksReadiness(request: Request): boolean {
  return request.method === "get" && request.path === READINESS_PATH;
}

function userAgentOf(request: Request): string | null {
  const agent = request.headers["user-agent"];

  return (Array.isArray(agent) ? agent[0] : agent) ?? null;
}

// hapi types the header as string | string[]; only the first value can carry the credential.
function bearerOf(request: Request): string | undefined {
  const authHeader = request.headers.authorization;

  return (Array.isArray(authHeader) ? authHeader[0] : authHeader)?.replace(
    "Bearer ",
    "",
  );
}

// A route that stamps no scope via `bearerScope` accepts any valid token; `admin` satisfies every scope.
function enforceRouteScope(request: Request, scopes: TokenScope[]): void {
  const required = requiredScope(request);

  enforceTrue(
    !(required && !scopes.includes("admin") && !scopes.includes(required)),
    denied(403, "insufficient_scope"),
    "insufficient scope",
  );
}

// The scope a route stamped via `bearerScope`, read out of hapi's per-route plugin config.
function requiredScope(request: Request): TokenScope | undefined {
  const { settings } = request.route;
  const routeConfig = settings.plugins as Record<
    string,
    { scope?: TokenScope } | undefined
  >;

  return routeConfig[STRATEGY]?.scope;
}

const scheme =
  (getPool: () => Pool | null): ServerAuthScheme =>
  () => ({
    authenticate: (request, h) => authenticateBearer(request, h, getPool()),
  });

export function registerBearerScope(
  server: Server,
  getPool: () => Pool | null,
): void {
  server.auth.scheme(STRATEGY, scheme(getPool));
  server.auth.strategy(STRATEGY, STRATEGY);
}
