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
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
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
import {
  computeScorecardLeadCost,
  type ScorecardLeadCostResult,
  type ScorecardPullRecord,
} from "../../../work/analytics/scorecard-lead-cost.js";
import { NOT_MEASURED_TILES } from "../../../work/analytics/scorecard-unmeasured.js";
import { withGivenTarget } from "../../../work/analytics/scorecard-targets.js";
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
  const taskCounts = await queryItemCounts(pool, readable);
  const rows = floorConfigured()
    ? await queryMergedLoopRows(pool, readable)
    : [];
  const tiles = [
    await qualityTile(pool, rows),
    ...(await leadCostTiles(pool, rows)),
    ...NOT_MEASURED_TILES,
  ].map(withGivenTarget);
  const body: Scorecard = { window_days: 30, tiles, items: taskCounts };

  return h.response(body);
}

async function queryItemCounts(
  pool: Pool,
  readable: string[] | null,
): Promise<Scorecard["items"]> {
  const { clause, params } = readableWhere(readable);
  const result = await pool.query(itemCountsSql(clause), params);
  const row = result.rows[0] ?? {};

  return { total: Number(row.total ?? 0), merged: Number(row.merged ?? 0) };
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

async function queryMergedLoopRows(
  pool: Pool,
  readable: string[] | null,
): Promise<MergedLoopRow[]> {
  const { clause, params } = readableWhere(readable);
  const result = await pool.query<MergedLoopRow>(
    mergedLoopTicketsSql(clause),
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

function readableWhere(readable: string[] | null): {
  clause: string;
  params: string[][];
} {
  return readable
    ? { clause: "lower(target_repo) = ANY($1)", params: [lowerRepos(readable)] }
    : { clause: "TRUE", params: [] };
}

/** The Quality gate, recomputed from floor runs and PR reviews each time the page opens; nothing is stored at merge time. */
async function qualityTile(
  pool: Pool,
  rows: readonly MergedLoopRow[],
): Promise<ScorecardTile> {
  if (!floorConfigured()) {
    return { id: "quality", status: "not_measured" };
  }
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

/** Median/P85 lead time and average cost per merged loop change, recomputed on each open from the readable repositories' merged pulls, issue events and floor runs. */
async function leadCostTiles(
  pool: Pool,
  rows: readonly MergedLoopRow[],
): Promise<ScorecardTile[]> {
  if (!floorConfigured()) {
    return [
      { id: "lead_time", status: "not_measured" },
      { id: "cost", status: "not_measured" },
    ];
  }
  const { leadTime, cost } = await recomputeLeadCost(pool, rows);

  return [leadTimeTile(leadTime), costTile(cost)];
}

const DAY_MS = 86_400_000;

async function recomputeLeadCost(
  pool: Pool,
  rows: readonly MergedLoopRow[],
): Promise<ScorecardLeadCostResult> {
  const now = new Date();
  const since = new Date(now.getTime() - 30 * DAY_MS).toISOString();
  const repos = [...groupRowsByRepo(rows).keys()];
  const pulls = (
    await Promise.all(repos.map((repo) => mergedPullsOf(pool, repo, since)))
  ).flat();

  return computeScorecardLeadCost({
    pulls,
    now,
    listIssueEvents: async (repo, issueNumber) =>
      (await projectOn(pool, repo)).issues.listEvents(issueNumber),
    runsFor: async (repo) => (await projectOn(pool, repo)).runs,
  });
}

function leadTimeTile(
  leadTime: ScorecardLeadCostResult["leadTime"],
): ScorecardTile {
  return {
    id: "lead_time",
    status: leadTime.itemCount === 0 ? "not_enough_runs" : "live",
    value: leadTime.medianSeconds,
    median_seconds: leadTime.medianSeconds,
    p85_seconds: leadTime.p85Seconds,
    item_count: leadTime.itemCount,
  };
}

function costTile(cost: ScorecardLeadCostResult["cost"]): ScorecardTile {
  return {
    id: "cost",
    status: cost.itemCount === 0 ? "not_enough_runs" : "live",
    value: cost.averageUsd,
    item_count: cost.itemCount,
  };
}

async function mergedPullsOf(
  pool: Pool,
  repo: string,
  since: string,
): Promise<ScorecardPullRecord[]> {
  const { pulls } = await projectOn(pool, repo);
  const merged = await pulls.listMergedSince(since);

  return merged.flatMap((pull) => toScorecardPull(repo, pull));
}

function toScorecardPull(repo: string, pull: PullRef): ScorecardPullRecord[] {
  if (pull.mergedAt === undefined) {
    return [];
  }

  return [
    {
      repo,
      prNumber: pull.number,
      branch: pull.branch,
      merged: true,
      openedAt: pull.createdAt ?? pull.mergedAt,
      mergedAt: pull.mergedAt,
    },
  ];
}

function groupRowsByRepo(
  rows: readonly MergedLoopRow[],
): Map<string, MergedLoopRow[]> {
  const byRepo = new Map<string, MergedLoopRow[]>();

  for (const row of rows) {
    byRepo.set(row.target_repo, [...(byRepo.get(row.target_repo) ?? []), row]);
  }

  return byRepo;
}
