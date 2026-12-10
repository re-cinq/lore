// Reads the repository declaration a route carries; kept apart from the guard so bearer-scope can read it without an import cycle.

import type { Request } from "@hapi/hapi";
import type { RepoLevel } from "../../work/auth/repo-access.js";

export const ROUTE_KEY = "repoGuard";

/** How a route finds the repository it concerns (FR-257), or that its answer spans several (FR-259). */
export type RepoSource =
  | { from: "path" }
  | {
      from: "query" | "payload";
      name: string;
      /** A visit's gateway token that names no repository here is let through, and the route answers for the repository of the visit's run. */
      visitOwnWhenAbsent?: true;
    }
  | {
      from: "record";
      find: (request: Request) => Promise<string | null> | string | null;
      /** How a visit's gateway token finds the record's repository, where `find` leaves the lookup to a guard of the route's own. */
      findForVisit?: (
        request: Request,
      ) => Promise<string | null> | string | null;
    }
  | { from: "spans" };

/** The repository level and lookup rule stamped onto a route's options. */
export interface RepoDeclaration {
  level: RepoLevel;
  source: RepoSource;
  /** The route serves only a repository Lore has onboarded (FR-497). */
  onboarded?: true;
  /** The route serves a minted token only a repository Lore has onboarded; every other caller is left to the repository level (ADR-056). */
  mintedOnboarded?: true;
}

/** Read the repository declaration stamped on a route by `repoLevel`, if any. */
export function repoDeclarationOf(request: {
  route: { settings: { app?: unknown } };
}): RepoDeclaration | undefined {
  const { settings } = request.route;
  const app = settings.app as
    Record<string, RepoDeclaration | undefined> | undefined;

  return app?.[ROUTE_KEY];
}
