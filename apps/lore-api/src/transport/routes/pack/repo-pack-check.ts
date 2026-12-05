import type { Pool } from "pg";
import type { Request, ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { withPool } from "../with-pool.js";
import { repoPackCheckDeps } from "../../../work/pack/production-pack-deps.js";
import {
  checkRepoPack,
  type CheckedPull,
  type RepoPackCheckResult,
} from "../../../work/pack/repo-pack-check.js";

const RepoPackCheckBody = z.object({
  pull_number: z.number().int().positive(),
});

const RepoPackCheckSchema = z.object({
  status: z.enum(["untouched", "unknown", "passed", "failed"]),
  refused: z.array(z.object({ path: z.string(), reason: z.string() })),
});

const OPTIONS = {
  ...bearerScope("admin"),
  ...repoLevel("admin"),
  validate: { payload: zodValidate(RepoPackCheckBody) },
};

export type RepoPackCheck = (
  pool: Pool,
  pull: CheckedPull,
) => Promise<RepoPackCheckResult>;

const production: RepoPackCheck = (pool, pull) =>
  checkRepoPack(repoPackCheckDeps(pool), pull);

/** POST /api/repos/{owner}/{repo}/pack/check — lints the repository's `.lore/` folder at a pull request's head and publishes the `lore/pack` check on it (specs/repo-packs FR-RP-27). */
export function repoPackCheckRoute(
  getPool: () => Pool | null,
  check: RepoPackCheck = production,
): ServerRoute {
  return {
    method: "POST",
    path: "/api/repos/{owner}/{repo}/pack/check",
    options: zodResponse(OPTIONS, RepoPackCheckSchema, {
      name: "RepoPackCheck",
      description:
        "What the pack linter said about the repository's .lore folder at the pull request's head: untouched when the pull request changes no pack file, unknown when the repository has no such pull request, else passed or failed with each refused file and its reason",
      errors: [400, 404],
    }),
    handler: withPool(getPool, async (pool, request, h) =>
      h.response(await check(pool, checkedPullOf(request))),
    ),
  };
}

function checkedPullOf(request: Request): CheckedPull {
  const { pull_number: pullNumber } = request.payload as z.infer<
    typeof RepoPackCheckBody
  >;

  return {
    repo: `${request.params.owner}/${request.params.repo}`,
    pullNumber,
  };
}
