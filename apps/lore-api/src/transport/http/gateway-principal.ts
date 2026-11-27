// The principal of a visit's gateway token (specs/visit-gateway-token FR-027 to FR-042): verified against the floor's keys and visit, bound to the run's repository, and capped to `context:read` and `context:write`.

import type Boom from "@hapi/boom";
import type { Pool } from "pg";
import { floorRepoOf } from "@re-cinq/lore-shared/floor/floor-items.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import {
  verifyGatewayToken,
  type GatewayTokenClaims,
  type GatewayTokenRefusalReason,
} from "@re-cinq/lore-shared/http/gateway-token.js";
import { checkGatewayVisitState } from "../../work/floor/gateway-visit-state.js";
import { runRepoOf } from "../../work/auth/run-repo.js";
import type { Principal, TokenScope } from "./auth.js";

/** The visit a gateway principal speaks for: its run and the repository (as `owner/name`) the run belongs to. */
export interface GatewayVisit {
  run: string;
  repo: string;
}

export type GatewayResolution =
  | { ok: true; scopes: TokenScope[]; gateway: GatewayVisit }
  | { ok: false; reason: GatewayTokenRefusalReason };

const KNOWN_SCOPES: Readonly<Record<string, TokenScope | undefined>> = {
  "context:read": "read",
  "context:write": "write",
};

/** Whether a bearer is shaped like a gateway token: a three-part token whose header names EdDSA. */
export function looksLikeGatewayToken(bearer: string): boolean {
  const parts = bearer.split(".");

  if (parts.length !== 3) {
    return false;
  }

  try {
    const header = JSON.parse(
      Buffer.from(parts[0], "base64url").toString("utf8"),
    ) as { alg?: unknown } | null;

    return header?.alg === "EdDSA";
  } catch {
    return false;
  }
}

/** A refused gateway token is answered 401 with its fixed reason, and the token is never logged (FR-033, FR-052). */
export async function gatewayPrincipal(
  pool: Pool,
  bearerToken: string,
): Promise<Principal> {
  const resolved = await resolveGatewayToken(pool, bearerToken);

  if (!resolved.ok) {
    throw gatewayRefusal(resolved.reason);
  }

  return {
    scopes: resolved.scopes,
    user: null,
    tokenHash: null,
    gateway: resolved.gateway,
  };
}

function gatewayRefusal(reason: string): Boom.Boom {
  return apiError(401, { reason })("invalid gateway token");
}

/** Verifies the token, its visit, and that its `repo` is the repository recorded for its `run` (FR-032). */
export async function resolveGatewayToken(
  pool: Pool,
  bearer: string,
): Promise<GatewayResolution> {
  const verified = await verifyGatewayToken(bearer, {
    floorApiUrl: process.env.FLOOR_API_URL ?? "",
  });

  if (!verified.ok) {
    return verified;
  }
  const visit = await checkGatewayVisitState(verified.claims.sub);

  if (!visit.ok) {
    return visit;
  }

  return bindGatewayRunRepo(pool, verified.claims);
}

async function bindGatewayRunRepo(
  pool: Pool,
  claims: GatewayTokenClaims,
): Promise<GatewayResolution> {
  const recorded = await runRepoOf(pool, claims.run);

  if (recorded === null || floorRepoOf(recorded) !== claims.repo) {
    return { ok: false, reason: "claims" };
  }

  return {
    ok: true,
    scopes: gatewayScopesOf(claims.scope),
    gateway: { run: claims.run, repo: recorded },
  };
}

/** Only the two scopes Lore knows are kept; any other word on the token is ignored (FR-041, FR-042). */
export function gatewayScopesOf(scope: string): TokenScope[] {
  const known = scope
    .split(/\s+/)
    .map((word) => KNOWN_SCOPES[word])
    .filter((granted): granted is TokenScope => granted !== undefined);

  return [...new Set(known)];
}

/** The only routes a gateway token may reach, each by its method (FR-041, FR-053): context, memory and graph, then what the tools an agent is offered read and write. Every one names a repository, a run or a plan, and the repository guards hold that to the visit's own repository (FR-054). */
const GATEWAY_ROUTES: ReadonlySet<string> = new Set([
  "GET /api/context",
  "POST /api/context",
  "GET /api/search-context",
  "GET /api/graph",
  "POST /api/memory",
  "POST /api/episode",
  "GET /api/repos/{owner}/{repo}/tickets/search",
  "GET /api/repos/{owner}/{repo}/implementation-loop",
  "GET /api/repos/{owner}/{repo}/ci-failures",
  "GET /api/repos/{owner}/{repo}/ci-jobs/{job_id}/log",
  "GET /api/repos/{owner}/{repo}/trace/{kind}",
  "POST /api/repos/{owner}/{repo}/explain",
  "GET /api/pr-status",
  "GET /api/floor-runs",
  "GET /api/assembly-runs/{id}",
  "GET /api/assembly-runs/{id}/nodes",
  "GET /api/assembly-runs/{id}/dod",
  "GET /api/assembly-runs/{id}/bag",
  "GET /api/assembly-runs/{id}/pull-files",
  "GET /api/assembly-runs/{id}/blob-previews",
  "GET /api/assembly-runs/{id}/blobs/{hash}",
  "GET /api/assembly-runs/{id}/nodes/{name}/logs",
  "GET /api/assembly-runs/{id}/visits/{visitId}/events",
  "GET /api/assembly-runs/{id}/turns",
  "GET /api/plans/{id}/agent-view",
  "POST /api/plans/{planId}/agent-edits",
]);

/** Whether a gateway token may reach a route, by the route's own method and path: allowing a read of a path allows no write of it. */
export function gatewayMayReach(method: string, routePath: string): boolean {
  return GATEWAY_ROUTES.has(`${method.toUpperCase()} ${routePath}`);
}

/** Every route a gateway token may reach, as `METHOD path`. */
export function gatewayRoutes(): string[] {
  return [...GATEWAY_ROUTES];
}
