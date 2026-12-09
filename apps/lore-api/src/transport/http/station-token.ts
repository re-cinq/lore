// The stations token: LORE_STATION_TOKEN as a token kind of its own (FR-100), accepted only on the routes the stations service calls (FR-344, FR-345) and refused on every other (FR-346).

import { secretEquals } from "@re-cinq/lore-shared/lib/secret-equals.js";
import type { TokenScope } from "./auth.js";

/** What the stations token may do on the routes of its list; each route's own declared scope still applies, and a route of the list that declares `admin` is one the stations service calls. */
export const STATION_SCOPES: TokenScope[] = [
  "read",
  "write",
  "task",
  "webhook",
  "admin",
];

const PLANS_PREFIX = "/api/plans";

/** The exact routes of FR-345, plus those the stations service calls directly or through shared helpers; `/api/plans` and everything under it is allowed by prefix. */
export const STATION_ROUTES: ReadonlySet<string> = new Set([
  "POST /api/pack/sync",
  "POST /api/session-summary",
  "POST /api/context",
  "GET /api/versions",
  "GET /api/github/installations",
  "POST /api/utopia/memory",
  "POST /api/repos/{owner}/{repo}/webhook/ensure",
  "POST /api/repos/{owner}/{repo}/onboarding/validate",
  "POST /api/repos/{owner}/{repo}/onboarding/webhook",
  "POST /api/repos/{owner}/{repo}/utopia/tracker",
  "POST /api/repos/{owner}/{repo}/utopia/releases",
  "POST /api/repos/{owner}/{repo}/utopia/commits",
  "POST /api/repos/{owner}/{repo}/utopia/backfill",
  "POST /api/repos/{owner}/{repo}/ci-token",
  "POST /api/repos/{owner}/{repo}/reconcile",
  "POST /api/repos/{owner}/{repo}/pack/check",
  "POST /api/repos/{owner}/{repo}/pack/sync",
  "GET /api/repos/{owner}/{repo}/tickets/search",
  "GET /api/repos/{owner}/{repo}/trace/{kind}",
]);

/** True when the presented bearer is the configured LORE_STATION_TOKEN (constant time; false while none is configured). */
export function isStationToken(bearerToken: string): boolean {
  const configured = process.env.LORE_STATION_TOKEN;

  return Boolean(configured) && secretEquals(bearerToken, configured as string);
}

/** True when the stations token may reach the route with this method and path template. */
export function stationMayReach(method: string, routePath: string): boolean {
  return (
    routePath === PLANS_PREFIX ||
    routePath.startsWith(`${PLANS_PREFIX}/`) ||
    STATION_ROUTES.has(`${method.toUpperCase()} ${routePath}`)
  );
}
