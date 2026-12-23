import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import type { WireOf } from "@re-cinq/lore-shared/lib/wire-schema.js";
import type {
  PipelineTaskSchema,
  PIPELINE_TASK_COLUMNS,
} from "@re-cinq/lore-shared/models/pipeline-task.js";
import { floorConfigured } from "@re-cinq/lore-shared/floor/floor-client.js";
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
  type ScorecardTile,
} from "../../../work/analytics/scorecard-model.js";
import {
  qualityGateOf,
  type MergedLoopTicket,
  type QualityGate,
} from "../../../work/analytics/scorecard-quality.js";
import { NOT_MEASURED_TILES } from "../../../work/analytics/scorecard-unmeasured.js";
import { projectOn } from "../../../outbound/project-boot.js";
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
    tiles: [await qualityTile(pool, readable), ...NOT_MEASURED_TILES],
    items: { total: Number(row.total ?? 0), merged: Number(row.merged ?? 0) },
  };

  return h.response(body);
}

const itemCountsSql = (scope: string) => `SELECT
          count(*) as total,
          count(*) FILTER (WHERE status = 'merged') as merged
        FROM pipeline.tasks
        WHERE created_at > now() - interval '30 days' AND ${scope}`;

type MergedLoopRow = Pick<
  WireOf<typeof PipelineTaskSchema.shape, typeof PIPELINE_TASK_COLUMNS>,
  "target_repo" | "issue_number" | "pr_number"
>;

/** The Quality gate, recomputed from floor runs and PR reviews each time the page opens; nothing is stored at merge time. */
async function qualityTile(
  pool: Pool,
  readable: string[] | null,
): Promise<ScorecardTile> {
  if (!floorConfigured()) {
    return { id: "quality", status: "not_measured" };
  }
  const rows = await queryMergedLoopRows(pool, readable);
  const gates = await Promise.all(
    [...groupRowsByRepo(rows)].map(([repo, repoRows]) =>
      repoQualityGate(pool, repo, repoRows),
    ),
  );
  const total = gates.reduce((sum, gate) => sum + gate.items.length, 0);
  const passed = gates.reduce((sum, gate) => sum + gate.passed, 0);

  return total === 0
    ? { id: "quality", status: "not_enough_runs", value: null }
    : { id: "quality", status: "live", value: passed / total };
}

async function queryMergedLoopRows(
  pool: Pool,
  readable: string[] | null,
): Promise<MergedLoopRow[]> {
  const scope = readable ? "lower(target_repo) = ANY($1)" : "TRUE";
  const params = readable ? [lowerRepos(readable)] : [];
  const result = await pool.query<MergedLoopRow>(
    mergedLoopTicketsSql(scope),
    params,
  );

  return result.rows;
}

const mergedLoopTicketsSql = (scope: string) => `SELECT
          target_repo, issue_number, pr_number
        FROM pipeline.tasks
        WHERE status = 'merged' AND task_type = 'implementation-loop'
          AND issue_number IS NOT NULL AND pr_number IS NOT NULL
          AND created_at > now() - interval '30 days' AND ${scope}`;

function groupRowsByRepo(
  rows: readonly MergedLoopRow[],
): Map<string, MergedLoopRow[]> {
  const byRepo = new Map<string, MergedLoopRow[]>();

  for (const row of rows) {
    byRepo.set(row.target_repo, [...(byRepo.get(row.target_repo) ?? []), row]);
  }

  return byRepo;
}

async function repoQualityGate(
  pool: Pool,
  repo: string,
  rows: readonly MergedLoopRow[],
): Promise<QualityGate> {
  const { runs, pulls } = await projectOn(pool, repo);
  const tickets: MergedLoopTicket[] = rows.map((row) => ({
    issueNumber: Number(row.issue_number),
    prNumber: Number(row.pr_number),
  }));

  return qualityGateOf({ runs, pulls }, tickets);
}
