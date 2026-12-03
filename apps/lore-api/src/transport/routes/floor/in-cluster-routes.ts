// The routes served only to a caller inside the cluster, each on its own shared bearer: a request that came through the ingress is answered 404.
import type { ServerRoute } from "@hapi/hapi";
import type { Pool } from "pg";
import { floorGitCredentialRoute } from "./git-credential.js";
import { lineStartRoute } from "./line-start-route.js";

/** The floor's git credential, and the line start an outside station service asks for. */
export function inClusterRoutes(getPool: () => Pool | null): ServerRoute[] {
  return [floorGitCredentialRoute(getPool), lineStartRoute(getPool)];
}
