// Who may make a change to a repository's settings: the route lets a maintainer in, and a patch that touches an administrator's setting needs `admin` (ADR-054).

import type { Request } from "@hapi/hapi";
import { adminOnlyChanges } from "../../../work/repo/admin-only-settings.js";
import { principalOf } from "../../http/bearer-scope.js";
import { enforceAdminFor } from "../../http/repo-guard.js";

type Settings = Record<string, unknown>;

/** The repository a settings request names in its path. */
export function settingsRepoOf(request: Request): string {
  return `${request.params.owner}/${request.params.repo}`;
}

/** Whose name the audit log gets: the person's login, or `service` for a token that names no one. */
export function actorOf(request: Request): string {
  return principalOf(request).user?.login ?? "service";
}

/** Refuses with 403, naming the settings, a person below `admin` whose patch changes what a maintainer may not. GitHub is asked again only for such a patch. */
export async function enforceMayChange(
  request: Request,
  patch: Settings | undefined,
  stored: Settings | null,
): Promise<void> {
  const changes = adminOnlyChanges(patch ?? {}, stored);

  if (changes.length > 0) {
    await enforceAdminFor(request, settingsRepoOf(request), changes.join(", "));
  }
}
