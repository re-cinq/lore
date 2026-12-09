import type { Pool } from "pg";
import type { ServerRoute } from "@hapi/hapi";
import { RepoPackSyncResultSchema } from "@re-cinq/lore-shared/models/pack-sync-state.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { withPool } from "../with-pool.js";
import { syncProductionRepoPack } from "../../../work/pack/production-pack-deps.js";
import type { LeasedRepoPackSync } from "../../../work/pack/sync-repo-pack.js";

const OPTIONS = { ...bearerScope("admin"), ...repoLevel("admin") };

export type RepoPackSyncRun = (
  pool: Pool,
  repo: string,
) => Promise<LeasedRepoPackSync>;

const production: RepoPackSyncRun = syncProductionRepoPack;

/** POST /api/repos/{owner}/{repo}/pack/sync — applies the repository's `.lore/` folder at its default branch head, under the repository's lease (specs/repo-packs FR-RP-06). */
export function repoPackSyncRoute(
  getPool: () => Pool | null,
  sync: RepoPackSyncRun = production,
): ServerRoute {
  return {
    method: "POST",
    path: "/api/repos/{owner}/{repo}/pack/sync",
    options: zodResponse(OPTIONS, RepoPackSyncResultSchema, {
      name: "RepoPackSync",
      description:
        "What applying the repository's .lore folder at its default branch head did: unchanged when that commit was already applied, applied with the changed entries and each refused file and its reason, failed with the error, or skipped when another replica holds the repository's lease",
      errors: [404],
    }),
    handler: withPool(getPool, async (pool, request, h) =>
      h.response(
        await sync(pool, `${request.params.owner}/${request.params.repo}`),
      ),
    ),
  };
}
