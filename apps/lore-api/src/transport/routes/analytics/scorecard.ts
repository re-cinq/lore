import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { zodResponse } from "../../http/zod-response.js";
import { bearerScope } from "../../http/bearer-scope.js";
import {
  readableReposOf,
  repoLevel,
  SPANS_REPOS,
} from "../../http/repo-guard.js";
import { lowerRepos } from "../../../work/analytics/readable-scope.js";
import {
  ScorecardSchema,
  type Scorecard,
} from "../../../work/analytics/scorecard-model.js";
import { NOT_MEASURED_TILES } from "../../../work/analytics/scorecard-unmeasured.js";
import { withPool } from "../with-pool.js";

/** The PDLC Scorecard: read-only, over a fixed 30-day window, limited to repositories the viewer can read. */
export function scorecardRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: "/api/analytics/scorecard",
    options: zodResponse(
      { ...bearerScope("read"), ...repoLevel("read", SPANS_REPOS) },
      ScorecardSchema,
      { name: "Scorecard", description: "PDLC Scorecard, last 30 days" },
    ),
    handler: withPool(getPool, serveScorecard),
  };
}

async function serveScorecard(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const readable = readableReposOf(request);
  const result = await pool.query(
    itemCountsSql(readable ? "lower(target_repo) = ANY($1)" : "TRUE"),
    readable ? [lowerRepos(readable)] : [],
  );
  const row = result.rows[0] ?? {};
  const body: Scorecard = {
    window_days: 30,
    tiles: [...NOT_MEASURED_TILES],
    items: { total: Number(row.total ?? 0), merged: Number(row.merged ?? 0) },
  };

  return h.response(body);
}

const itemCountsSql = (scope: string) => `SELECT
          count(*) as total,
          count(*) FILTER (WHERE status = 'merged') as merged
        FROM pipeline.tasks
        WHERE created_at > now() - interval '30 days' AND ${scope}`;
