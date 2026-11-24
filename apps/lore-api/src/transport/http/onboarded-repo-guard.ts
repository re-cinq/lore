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
import { repoAt, repoLocationOf } from "./repo-guard.js";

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

    return h.continue;
  });
}

/** The repository a route that serves only onboarded repositories names; null on every other route. */
function onboardedRepoNamedBy(request: Request): string | null {
  if (repoDeclarationOf(request)?.onboarded !== true) {
    return null;
  }
  const location = repoLocationOf(request);

  return location ? repoAt(request, location) : null;
}
