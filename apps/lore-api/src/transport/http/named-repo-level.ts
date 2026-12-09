// The level of a caller on the repository a request names in its body (#4341): the route's guard read the caller's level on the name in the path, which the repository's row holds, and the request then acts on GitHub under another name.

import type { Request } from "@hapi/hapi";
import { enforceRepoOpen } from "./repo-guard.js";

/** Refuses with 403 a person who is not `admin` of `repo` when it is another name than the `stored` one the route's guard checked. A name that is the stored one was checked already; the stations' token passes this guard as it passes the route's. */
export async function enforceNamedOpen(
  request: Request,
  { stored, repo }: { stored: string; repo: string },
): Promise<void> {
  if (repo !== stored) {
    await enforceRepoOpen(request, repo, "admin");
  }
}
