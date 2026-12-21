// The lore-api routes the token a person got through the people gateway may reach (ADR-057, specs/mcp-gateway-sign-in FR-055 to FR-058): what planning needs and what a person reads to follow a run to its pull request. Kept here so the gateway's tests hold the tools it offers people to the same list lore-api enforces.

import { gatewayRoutes } from "./gateway-routes.js";

/** What an agent's visit may reach and a person may not: an episode is an agent's own note of its work. */
const NOT_FOR_PEOPLE: ReadonlySet<string> = new Set(["POST /api/episode"]);

/** The steps of the planning flow a person takes: the first draft, a refine of every waiting section, the prototype, the check, the approval and the reopening. Deleting a plan and the spec work's own steps are not among them. */
const PLAN_STEPS = [
  "drafting",
  "refine-all",
  "prototype",
  "validate",
  "approve",
  "reopen",
];

/** What a person reaches beside an agent's routes: the repositories to choose from, which build runs, and a repository's plans with the making of a new one (its record, then its user story; its intent is an agent edit, an agent's route already). */
const ONLY_FOR_PEOPLE = [
  "GET /api/repos",
  "GET /api/versions",
  "GET /api/repos/{owner}/{repo}/plans",
  "POST /api/plans",
  "POST /api/plans/{id}/story",
  ...PLAN_STEPS.map(
    (step) => `POST /api/repos/{owner}/{repo}/plans/{id}/${step}`,
  ),
];

const PEOPLE_GATEWAY_ROUTES: ReadonlySet<string> = new Set([
  ...gatewayRoutes().filter((route) => !NOT_FOR_PEOPLE.has(route)),
  ...ONLY_FOR_PEOPLE,
]);

/** The memory verbs a person may ask of the one memory route: reading ones only. */
const PEOPLE_MEMORY_ACTIONS: ReadonlySet<string> = new Set([
  "read",
  "search",
  "list",
]);

/** Whether a person's people-gateway token may reach a route, by the route's own method and path. */
export function peopleGatewayMayReach(
  method: string,
  routePath: string,
): boolean {
  return PEOPLE_GATEWAY_ROUTES.has(`${method.toUpperCase()} ${routePath}`);
}

/** Whether a person's people-gateway token may ask this verb of the memory route. */
export function peopleGatewayMayAskMemory(action: unknown): boolean {
  return typeof action === "string" && PEOPLE_MEMORY_ACTIONS.has(action);
}

/** Every route a person's people-gateway token may reach, as `METHOD path`. */
export function peopleGatewayRoutes(): string[] {
  return [...PEOPLE_GATEWAY_ROUTES];
}
