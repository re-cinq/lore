// A person's session may reach a repository's routes only when they can open the repository (ADR-053). One guard for every route that names the repository in its path, so a route added later is covered without asking.

import { recordRefusedRequest } from "@re-cinq/lore-shared/otel/metrics.js";
import type {
  Request,
  ResponseToolkit,
  RouteOptions,
  Server,
} from "@hapi/hapi";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  SIGN_IN_LIST_ONLY,
  type RepoAccess,
  type RepoLevel,
} from "../../work/auth/repo-access.js";
import { principalOf } from "./bearer-scope.js";
import {
  ROUTE_KEY,
  repoDeclarationOf,
  type RepoDeclaration,
  type RepoSource,
} from "./repo-declaration.js";

const KEY = "repoAccess";

export type { RepoLevel };
export { repoDeclarationOf };
export type { RepoDeclaration, RepoSource };

/** Declared in place of a way to find one repository, by a route whose answer can hold rows of several (FR-259). */
export const SPANS_REPOS: RepoSource = { from: "spans" };

/** Declare a route's required repository level and how its repository is found, beside `bearerScope` (FR-001, FR-257, FR-259). */
export function repoLevel(
  level: RepoLevel,
  source: RepoSource = { from: "path" },
): Pick<RouteOptions, "app"> {
  return { app: { [ROUTE_KEY]: { level, source } satisfies RepoDeclaration } };
}

/** The repositories a person may read on a route that spans them: their sign-in list. A gateway token's list is its run's repository alone (SC-002). Null for a service token, which reads every row (FR-260). */
export function readableReposOf(request: Request): string[] | null {
  const principal = principalOf(request);

  if (principal.gateway) {
    return [principal.gateway.repo];
  }

  return principal.user?.repos ?? null;
}

/** Whether a repository's row is refused to every caller: no GitHub id, or an id another row holds (FR-052, FR-053). */
export type IdentityRefused = (repo: string) => Promise<boolean>;

/** Service tokens, anonymous routes and routes that name no repository pass the person check untouched; with an identity check, every authenticated caller is refused a repository whose row is refused (FR-052, FR-053). */
export function registerRepoGuard(
  server: Server,
  access: RepoAccess,
  identityRefused?: IdentityRefused,
): void {
  (server.app as Record<string, unknown>)[KEY] = access;
  server.ext("onPreHandler", async (request: Request, h: ResponseToolkit) => {
    await enforceGatewayRepo(request);
    const ci = ciIdentityOf(request);
    const repo = await repoToCheck(request, ci, identityRefused);

    if (repo) {
      await enforceReachableByCaller(request, repo, ci);
      await enforceIdentityResolved(repo, identityRefused);
    }

    return h.continue;
  });
}

/** A gateway token reaches only the repository of its run: a request naming another, or none, is refused (FR-032, SC-002), but for a route that answers a visit naming none for its own repository (FR-060). */
async function enforceGatewayRepo(request: Request): Promise<void> {
  const gateway = request.auth.isAuthenticated
    ? principalOf(request).gateway
    : null;

  if (!gateway) {
    return;
  }
  const named = await gatewayNamedRepo(request);

  if (named === null && answersOwnRepoWhenUnnamed(request)) {
    return;
  }

  enforceTrue(
    named !== null && named.toLowerCase() === gateway.repo.toLowerCase(),
    refusedRepo,
    "repository not allowed",
  );
}

function answersOwnRepoWhenUnnamed(request: Request): boolean {
  const source = repoDeclarationOf(request)?.source;

  return (
    (source?.from === "query" || source?.from === "payload") &&
    source.visitOwnWhenAbsent === true
  );
}

/** The repository a gateway request names: where its route declares it, the repository of the record it names (FR-054), else the `ref` of an episode (`owner/name#n`). */
async function gatewayNamedRepo(request: Request): Promise<string | null> {
  const declared = repoDeclarationOf(request);

  if (declared?.source.from === "record") {
    return recordRepoForVisit(request, declared.source);
  }
  const location = declared ? repoLocationOf(request) : null;

  if (location) {
    return repoAt(request, location);
  }

  return request.route.path === "/api/episode" ? episodeRefRepo(request) : null;
}

/** A run route leaves `find` to its own guard and answers a visit through `findForVisit`; any other record is found the way a person's is. */
async function recordRepoForVisit(
  request: Request,
  source: Extract<RepoSource, { from: "record" }>,
): Promise<string | null> {
  const find = source.findForVisit ?? source.find;

  return find(request);
}

function episodeRefRepo(request: Request): string | null {
  const ref = (request.payload as { ref?: unknown } | null)?.ref;

  return typeof ref === "string" && ref.length > 0 ? ref.split("#")[0] : null;
}

/** The repository a request names, when its caller is checked: a person or a CI run, and every authenticated caller once identity is enforced. */
async function repoToCheck(
  request: Request,
  ci: { repository: string } | null,
  identityRefused?: IdentityRefused,
): Promise<string | null> {
  if (!request.auth.isAuthenticated) {
    return null;
  }

  if (isPerson(request) || ci) {
    return repoNamedBy(request);
  }

  // A service token's route never pays for a record lookup: only a repository the request itself names is checked for identity.
  return identityRefused && repoLocationOf(request)
    ? repoNamedBy(request)
    : null;
}

async function enforceIdentityResolved(
  repo: string,
  identityRefused?: IdentityRefused,
): Promise<void> {
  enforceTrue(
    !identityRefused || !(await identityRefused(repo)),
    apiError(403),
    "repository identity unresolved",
  );
}

async function enforceReachableByCaller(
  request: Request,
  repo: string,
  ci: { repository: string } | null,
): Promise<void> {
  if (isPerson(request) || ci) {
    await enforceRepoReachable(request, repo, ci);
  }
}

/** For a route that names a repository: refuses a person whose GitHub permission is below the route's declared level (default `read`) with 403 (FR-007). */
export async function enforceRepoOpen(
  request: Request,
  repo: string,
  level: RepoLevel = repoDeclarationOf(request)?.level ?? "read",
): Promise<void> {
  if (!request.auth.isAuthenticated) {
    return;
  }
  enforceTrue(
    await repoAccessOf(request).canOpen(principalOf(request), repo, level),
    refusedRepo,
    "repository not allowed",
  );
}

/** For a change only an administrator may make on a route a maintainer reaches: refuses anyone below `admin` with 403, naming the change. */
export async function enforceAdminFor(
  request: Request,
  repo: string,
  change: string,
): Promise<void> {
  enforceTrue(
    await repoAccessOf(request).canOpen(principalOf(request), repo, "admin"),
    refusedRepo,
    `only an administrator of the repository can change ${change}`,
  );
}

/** The server's repo access; a server built without the guard answers from the sign-in list alone. */
export function repoAccessOf(request: Request): RepoAccess {
  const held = (request.server.app as Record<string, unknown>)[KEY];

  return (held as RepoAccess | undefined) ?? SIGN_IN_LIST_ONLY;
}

async function enforceRepoReachable(
  request: Request,
  repo: string,
  ci: { repository: string } | null,
): Promise<void> {
  if (!ci) {
    await enforceRepoOpen(request, repo);

    return;
  }
  enforceTrue(
    repo.toLowerCase() === ci.repository.toLowerCase(),
    refusedRepo,
    "repository not allowed",
  );
}

/** The verified CI run behind an authenticated request, which may reach only its own repository (FR-313). */
function ciIdentityOf(request: Request) {
  return request.auth.isAuthenticated
    ? (principalOf(request).ciIdentity ?? null)
    : null;
}

/** Only a person's session is checked against a repository, so a service token's route never pays for finding it. */
function isPerson(request: Request): boolean {
  return request.auth.isAuthenticated && principalOf(request).user !== null;
}

/** Where a request carries the name of its repository: its `{owner}/{repo}` path parameters, or a query or payload field. */
export type RepoLocation =
  { from: "path" } | { from: "query" | "payload"; name: string };

/** Where a route's repository name sits: as the route declared it, else its path parameters. Null for a record or a route spanning repositories. */
export function repoLocationOf(request: {
  route: { settings: { app?: unknown } };
}): RepoLocation | null {
  const source = repoDeclarationOf(request)?.source ?? { from: "path" };

  return source.from === "record" || source.from === "spans" ? null : source;
}

/** The repository name a request carries at a location, if it holds one. */
export function repoAt(
  request: Request,
  location: RepoLocation,
): string | null {
  return location.from === "path"
    ? pathRepo(request)
    : fieldNamed(request, location);
}

/** The repository a request concerns: where the route declared it, else its `{owner}/{repo}` path parameters. */
async function repoNamedBy(request: Request): Promise<string | null> {
  const declared = repoDeclarationOf(request);

  if (declared?.source.from === "record") {
    return declared.source.find(request);
  }
  const location = repoLocationOf(request);

  return location ? repoAt(request, location) : null;
}

function pathRepo(request: Request): string | null {
  const { owner, repo } = request.params as { owner?: string; repo?: string };

  return owner && repo ? `${owner}/${repo}` : null;
}

function fieldNamed(
  request: Request,
  source: { from: "query" | "payload"; name: string },
): string | null {
  const holder = source.from === "query" ? request.query : request.payload;
  const named = (holder as Record<string, unknown> | null)?.[source.name];

  return typeof named === "string" && named ? named : null;
}

function refusedRepo(message: string) {
  recordRefusedRequest("repository_not_allowed");

  return apiError(403)(message);
}
