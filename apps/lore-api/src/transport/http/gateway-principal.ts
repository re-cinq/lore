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

/** The routes of context, memory and graph that a gateway token may reach (FR-041). */
const GATEWAY_ROUTES: ReadonlySet<string> = new Set([
  "/api/context",
  "/api/search-context",
  "/api/graph",
  "/api/memory",
  "/api/episode",
]);

export function gatewayMayReach(routePath: string): boolean {
  return GATEWAY_ROUTES.has(routePath);
}
