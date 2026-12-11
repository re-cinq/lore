// The lore-api routes a visit's gateway token may reach (specs/visit-gateway-token FR-041, FR-053). Kept here so the gateway's tests hold the tools it offers to the same list lore-api enforces.

/** Each route by its method: context, memory and graph, then what the tools an agent is offered read and write. Every one names a repository, a run or a plan, and lore-api's repository guards hold that to the visit's own repository (FR-054); the one skill a pod downloads names none, and lore-api answers it for the visit's own repository from the token alone. */
const GATEWAY_ROUTES: ReadonlySet<string> = new Set([
  "GET /api/context",
  "POST /api/context",
  "GET /api/search-context",
  "GET /api/graph",
  "GET /api/skill-definitions/{name}",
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
