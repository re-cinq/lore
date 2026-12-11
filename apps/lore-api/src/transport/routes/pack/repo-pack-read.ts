import type { Pool } from "pg";
import type { ServerRoute } from "@hapi/hapi";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { withPool } from "../with-pool.js";
import {
  RepoPackViewSchema,
  type RepoPackView,
} from "../../../work/pack/read-repo-pack.js";
import { readProductionRepoPack } from "../../../work/pack/production-pack-deps.js";

type RepoPackRead = (pool: Pool, repo: string) => Promise<RepoPackView>;

const OPTIONS = { ...bearerScope("read"), ...repoLevel("read") };

const DESCRIPTION =
  "The repository's last .lore sync and the layer that set each value of its agents";

/** GET /api/repos/{owner}/{repo}/pack — the repository's last `.lore` sync and the layer that set each value of its agents. */
export function repoPackReadRoute(
  getPool: () => Pool | null,
  read: RepoPackRead = readProductionRepoPack,
): ServerRoute {
  return {
    method: "GET",
    path: "/api/repos/{owner}/{repo}/pack",
    options: zodResponse(OPTIONS, RepoPackViewSchema, {
      name: "RepoPack",
      description: DESCRIPTION,
      errors: [404],
    }),
    handler: withPool(getPool, async (pool, request, h) =>
      h.response(
        await read(pool, `${request.params.owner}/${request.params.repo}`),
      ),
    ),
  };
}
