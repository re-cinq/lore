import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { UtopiaCoverageBackfillSummarySchema } from "@re-cinq/lore-shared/utopia/coverage-backfill-summary.js";
import { zodResponse } from "../../../http/zod-response.js";
import { bearerScope } from "../../../http/bearer-scope.js";
import { repoLevel } from "../../../http/repo-guard.js";
import { withPool } from "../../with-pool.js";
import { backfillCoverage } from "../../../../work/utopia/test-coverage/backfill-coverage.js";
import { coverageBackfillDepsFor } from "../../../../work/utopia/test-coverage/coverage-backfill-deps.js";
import { enforceRepoHeld, enforceUtopiaConfigured } from "./setup.js";

/** POST /api/repos/{owner}/{repo}/utopia/backfill/coverage — every source file on the repo's default branch and every test of its latest report, mirrored into its Utopia knowledge base when the ledger holds nothing for them (specs/utopia-graph-mirror FR7.13). */
export function utopiaCoverageBackfillRoute(
  getPool: () => Pool | null,
): ServerRoute {
  return {
    method: "POST",
    path: "/api/repos/{owner}/{repo}/utopia/backfill/coverage",
    options: zodResponse(
      { ...bearerScope("admin"), ...repoLevel("admin") },
      UtopiaCoverageBackfillSummarySchema,
      {
        name: "UtopiaCoverageBackfillSummary",
        description:
          "The head the source files were read at, the report the tests came from, the files mirrored and left alone per kind with Utopia's created/updated/unchanged item counts, and each file or item that did not land",
        errors: [404, 409],
      },
    ),
    handler: withPool(getPool, serveCoverageBackfill),
  };
}

async function serveCoverageBackfill(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const repo = `${request.params.owner}/${request.params.repo}`;

  enforceUtopiaConfigured();
  await enforceRepoHeld(pool, repo);
  const deps = await coverageBackfillDepsFor(pool, repo);

  enforceTrue(
    deps,
    apiError(409, { code: "utopia_not_set_up" }),
    `${repo} has no Utopia source and this deployment cannot set one up: run POST /api/repos/${repo}/utopia/setup first`,
  );

  return h.response(await backfillCoverage(deps));
}
