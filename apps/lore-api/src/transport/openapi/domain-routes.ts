/** Domain-route OpenAPI sidecar (ADR-035 fork 3): schemas for hand-validated routes + wildcard verb table. */

import type { ZodType } from "zod";
import { LineStartBody } from "../routes/floor/line-start-body.js";
import {
  ClientMetadataBody,
  ConsentAnswer,
  TokenRequestBody,
} from "../routes/oauth/oauth-schemas.js";

/** Concrete verbs for method:"*" routes (currently empty: split routes to per-verb + 405 fallback). */
export const WILDCARD_METHODS: Record<string, string[]> = {};

/** Paths where wildcard route exists ONLY to answer 405; undeclaredWildcards() fails if not listed. */
export const METHOD_NOT_ALLOWED_FALLBACKS: string[] = ["/api/tokens"];

/** How a domain-validated write route's request body is documented. */
export type DomainBody =
  | { schema: ZodType; freeform?: false }
  | { schema?: undefined; freeform: true };

/** Request body for domain-validated write route: schema lifts zod, freeform marks uncovered. */
export const DOMAIN_BODIES: Record<string, DomainBody> = {
  // The line start an outside station service asks for: the handler validates it, so a bad body is a problem document rather than hapi's 400.
  "POST /api/floor/assembly-lines/{lineId}/start": { schema: LineStartBody },
  // A client registration: the handler validates it, so a bad body is answered as RFC 7591 says, not with hapi's 400 (ADR-057).
  "POST /api/oauth/register": { schema: ClientMetadataBody },
  "POST /api/oauth/authorize": { schema: ConsentAnswer },
  "POST /api/oauth/token": { schema: TokenRequestBody },

  // tokens — a plain TS interface + residual checks; no single zod schema.
  "POST /api/tokens": { freeform: true },
};

/** Write routes whose JSON body may be left out: the document publishes it as not required. */
export const OPTIONAL_BODIES = new Set<string>([
  // The repo is the path param; `github_repo` is sent only for a repository GitHub renamed, and a station of an earlier build sends no body.
  "POST /api/repos/{owner}/{repo}/onboarding/webhook",
  // No body asks for the deployment's target.
  "POST /api/repos/{owner}/{repo}/utopia/edge-switch",
]);

/** Write routes with no request body: action driven by path params + server state. */
export const BODYLESS_WRITES = new Set<string>([
  // Retired: the route refuses with 410 and reads no body.
  "POST /api/repos/{owner}/{repo}/agent-definitions",
  "PUT /api/repos/{owner}/{repo}/agent-definitions/{name}",
  "PUT /api/agent-definitions/{name}",
  // The repo and the ticket are the path params; the guards read the ticket from GitHub.
  "POST /api/repos/{owner}/{repo}/loops/implementation/tickets/{issue}/start",
  "POST /api/repos/{owner}/{repo}/webhook/ensure",
  // The repo is the path param; which workflows are missing or stale is read from its default branch by the stations.
  "POST /api/repos/{owner}/{repo}/workflow-update",
  // The job to run is the path param; a courier posts it with no body at all.
  "POST /api/maintenance/{job}",
  // The repo and the week are the path params; the week's changes are read from GitHub by the run.
  "POST /api/repos/{owner}/{repo}/changelog/{week}/intro",
  // The repo is the path param; the head to release is read from its default branch, and what merged since the last release is the line's collect step to find.
  "POST /api/repos/{owner}/{repo}/release",
  // The repo and the line are path params; the line must be one the repository's last sync lists.
  "POST /api/repos/{owner}/{repo}/lines/{line}/start",
  // The run to upgrade is the path param; its inputs and the line's newest version are read from the floor.
  "POST /api/assembly-runs/{id}/upgrade",
  // The repo is the path param; what to mirror is read from its default branch.
  "POST /api/repos/{owner}/{repo}/utopia/backfill",
  // The repo is the path param; its source files are read from its default branch and its tests from the branch's latest report.
  "POST /api/repos/{owner}/{repo}/utopia/backfill/coverage",
  // The repo is the path param; where to start is the cursor its settings hold.
  "POST /api/repos/{owner}/{repo}/utopia/tracker",
  // The repo is the path param; every tag and published release is read from GitHub.
  "POST /api/repos/{owner}/{repo}/utopia/releases",
  // The repo is the path param; it takes nothing else, and what it forgets is the repo's own walk cursors and stored test and code commits.
  "POST /api/repos/{owner}/{repo}/utopia/reset",
  // The repo is the path param; where to start is the cursor each of its memory sources holds.
  "POST /api/repos/{owner}/{repo}/utopia/memory",
  // The org base is the deployment's GITHUB_ORG; where to start is the cursor each of its memory sources holds.
  "POST /api/utopia/memory",
  // The pack repo is the deployment's LORE_PACK_REPO; the commit to apply is its head.
  "POST /api/pack/sync",
  // The session to end is the bearer token the request carries.
  "POST /api/auth/logout",
  // The plan and its current status are the path param; the route reopens it only when approved.
  "POST /api/repos/{owner}/{repo}/plans/{id}/author-waiting",
  // The plan is the path param; its repository is read from the plan, and the route reopens it only when approved.
  "POST /api/plans/{id}/author-waiting",
  // The repo is the path param; the key is minted for it and its GitHub ids are read from GitHub.
  "POST /api/repos/{owner}/{repo}/ci-token",
  // The repo is the path param; the route takes no body and moves what its row says is not yet moved.
  "POST /api/repos/{owner}/{repo}/reconcile",
  // The repo is the path param; the commit to apply is its default branch head.
  "POST /api/repos/{owner}/{repo}/pack/sync",
]);

/** Look up the documented body for a write route with no `zodValidate` schema. */
export function domainBody(
  method: string,
  hapiPath: string,
): DomainBody | undefined {
  return DOMAIN_BODIES[`${method.toUpperCase()} ${hapiPath}`];
}
