// A person's session may read only the runs of the repositories GitHub showed at sign-in (ADR-053): the check the web tier's proxy made, now made where the run routes are.

import type {
  Request,
  ResponseToolkit,
  RouteOptions,
  Server,
} from "@hapi/hapi";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { UserIdentity } from "./auth.js";
import { principalOf } from "./bearer-scope.js";
import type { RepoLevel } from "../../work/auth/repo-access.js";
import type { RepoOnboarded } from "./onboarded-repo-guard.js";
import { logStationServiceRefusal } from "./station-service-refusal-log.js";
import { enforceRepoOpen, type RepoSource } from "./repo-guard.js";
import {
  ROUTE_KEY,
  repoDeclarationOf,
  type RepoDeclaration,
} from "./repo-declaration.js";

/** Run routes declare their level with this source; `registerRunRepoGuard` resolves the run's repository, answers 404 when absent, and enforces that level. */
export const RUN_RECORD: RepoSource = {
  from: "record",
  find: () => null,
  findForVisit: runRepoOnServer,
};

const KEY = "runRepoOf";

/** The repository of the run a request names, for a visit's gateway token: read through the server's own run lookup, so a server without one answers none and the token is refused. */
function runRepoOnServer(request: Request): Promise<string | null> | null {
  const repoOf = (request.server.app as Record<string, unknown>)[KEY] as
    RunRepoOf | undefined;
  const runId = request.params.id as string | undefined;

  return repoOf && runId && namesRun(request.path) ? repoOf(runId) : null;
}

/** The run routes and their older spelling, which serves the same reads. */
const RUN_ROUTES = ["/api/assembly-runs/", "/api/assembly-lines/"];

export type RunRepoOf = (runId: string) => Promise<string | null>;

/** `repoLevel` for a run route a minted token reaches only while the run's repository is onboarded (ADR-056). */
export function onboardedRunLevel(level: RepoLevel): Pick<RouteOptions, "app"> {
  const declaration: RepoDeclaration = {
    level,
    source: RUN_RECORD,
    onboarded: true,
  };

  return { app: { [ROUTE_KEY]: declaration } };
}

/** Service tokens, and a route that names no run (the list), pass untouched. */
export function registerRunRepoGuard(
  server: Server,
  repoOf: RunRepoOf,
  isOnboarded: RepoOnboarded,
): void {
  (server.app as Record<string, unknown>)[KEY] = repoOf;
  server.ext("onPreHandler", async (request: Request, h: ResponseToolkit) => {
    const runId = request.params.id;

    if (runId && namesRun(request.path)) {
      await enforcePersonRun(request, repoOf, runId);
      await enforceMintedRun(request, repoOf, isOnboarded, runId);
    }

    return h.continue;
  });
}

async function enforcePersonRun(
  request: Request,
  repoOf: RunRepoOf,
  runId: string,
): Promise<void> {
  if (!personOf(request)) {
    return;
  }
  const repo = await repoOf(runId);

  enforceTrue(repo !== null, apiError(404), "run not found");
  await enforceRepoOpen(request, repo);
}

async function enforceMintedRun(
  request: Request,
  repoOf: RunRepoOf,
  isOnboarded: RepoOnboarded,
  runId: string,
): Promise<void> {
  if (!reachesOnboardedOnly(request)) {
    return;
  }
  await enforceOnboardedRepo(request, await repoOf(runId), isOnboarded);
}

function reachesOnboardedOnly(request: Request): boolean {
  return (
    request.auth.isAuthenticated &&
    principalOf(request).minted === true &&
    repoDeclarationOf(request)?.onboarded === true
  );
}

async function enforceOnboardedRepo(
  request: Request,
  repo: string | null,
  isOnboarded: RepoOnboarded,
): Promise<void> {
  if (repo === null) {
    logRunRefusal(request, "run_not_found");
  }
  enforceTrue(repo !== null, apiError(404), "run not found");
  const onboarded = await isOnboarded(repo);

  if (!onboarded) {
    logRunRefusal(request, "repo_not_onboarded");
  }
  enforceTrue(onboarded, apiError(404), "run not found");
}

function logRunRefusal(request: Request, reason: string): void {
  const { method, path } = request.route;

  logStationServiceRefusal(404, reason, `${method.toUpperCase()} ${path}`);
}

function namesRun(path: string): boolean {
  return RUN_ROUTES.some((prefix) => path.startsWith(prefix));
}

function personOf(request: Request): UserIdentity | null {
  return request.auth.isAuthenticated ? principalOf(request).user : null;
}
