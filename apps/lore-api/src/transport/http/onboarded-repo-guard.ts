// The routes a repository's CI calls answer 404 for a repository Lore has not onboarded, whoever calls them, before they write anything (FR-497).

import type {
  Request,
  ResponseToolkit,
  RouteOptions,
  Server,
} from "@hapi/hapi";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { RepoLevel } from "../../work/auth/repo-access.js";
import {
  ROUTE_KEY,
  repoDeclarationOf,
  type RepoDeclaration,
  type RepoSource,
} from "./repo-declaration.js";
import { principalOf } from "./bearer-scope.js";
import { repoAt, repoLocationOf } from "./repo-guard.js";
import { logRouteRefusal } from "./station-service-refusal-log.js";

/** The code a refusal of a repository Lore has not onboarded carries, so a client can tell it from a route it does not know (FR-497). */
export const REPO_NOT_ONBOARDED = "repo_not_onboarded";

/** Whether Lore has onboarded a repository. */
export type RepoOnboarded = (repo: string) => Promise<boolean>;

/** `repoLevel` for a route that serves only a repository Lore has onboarded (FR-497). */
export function onboardedRepoLevel(
  level: RepoLevel,
  source: RepoSource = { from: "path" },
): Pick<RouteOptions, "app"> {
  const declaration: RepoDeclaration = { level, source, onboarded: true };

  return { app: { [ROUTE_KEY]: declaration } };
}

/** `repoLevel` for a station-service route that serves a minted token only a repository Lore has onboarded (ADR-056). */
export function stationServiceRepoLevel(
  level: RepoLevel,
): Pick<RouteOptions, "app"> {
  const declaration: RepoDeclaration = {
    level,
    source: { from: "path" },
    mintedOnboarded: true,
  };

  return { app: { [ROUTE_KEY]: declaration } };
}

/** Register after the repository guard, so a caller it refuses learns nothing about which repositories Lore holds. */
export function registerOnboardedRepoGuard(
  server: Server,
  isOnboarded: RepoOnboarded,
): void {
  server.ext("onPreHandler", async (request: Request, h: ResponseToolkit) => {
    const repo = onboardedRepoNamedBy(request);

    if (repo) {
      enforceTrue(
        await isOnboarded(repo),
        apiError(404, { code: REPO_NOT_ONBOARDED }),
        "repository not onboarded",
      );
    }
    await enforceMintedOnboarded(request, isOnboarded);

    return h.continue;
  });
}

async function enforceMintedOnboarded(
  request: Request,
  isOnboarded: RepoOnboarded,
): Promise<void> {
  const repo = mintedRepoNamedBy(request);

  if (repo === null || (await isOnboarded(repo))) {
    return;
  }
  logRouteRefusal(request, REPO_NOT_ONBOARDED);
  throw apiError(404)("repository not found");
}

/** The repository a minted token names on a station-service route; null for every other caller and route. */
function mintedRepoNamedBy(request: Request): string | null {
  const declared = repoDeclarationOf(request)?.mintedOnboarded === true;
  const minted = request.auth.isAuthenticated && principalOf(request).minted;

  return declared && minted ? repoNamedBy(request) : null;
}

function repoNamedBy(request: Request): string | null {
  const location = repoLocationOf(request);

  return location ? repoAt(request, location) : null;
}

/** The repository a route that serves only onboarded repositories names; null on every other route. */
function onboardedRepoNamedBy(request: Request): string | null {
  if (repoDeclarationOf(request)?.onboarded !== true) {
    return null;
  }

  return repoNamedBy(request);
}
