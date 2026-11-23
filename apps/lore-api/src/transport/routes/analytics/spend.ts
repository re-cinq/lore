import { selectList } from "@re-cinq/lore-shared/lib/row.js";
import { wireSchema } from "@re-cinq/lore-shared/lib/wire-schema.js";
import {
  JobRunSchema,
  JOB_RUN_COLUMNS,
} from "@re-cinq/lore-shared/models/job-run.js";
import { zodResponse } from "../../http/zod-response.js";
import { z } from "zod";
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { bearerScope } from "../../http/bearer-scope.js";
import {
  readableReposOf,
  repoLevel,
  SPANS_REPOS,
} from "../../http/repo-guard.js";
import {
  lowerRepos,
  scopeLlmCalls,
  type ReadableRepos,
} from "../../../work/analytics/readable-scope.js";
import { withPool } from "../with-pool.js";

// The analytics screen's six reads, one caller (old month-to-date /api/spend moved into /api/analytics/spend-window); job_runs alone derives from the pipeline.job_runs model, not an inline aggregate.
const AnalyticsOverviewSchema = z.object({
  task_summary: z
    .object({
      total: z.number(),
      succeeded: z.number(),
      failed: z.number(),
      active: z.number(),
    })
    .nullable(),
  usage_by_task_type: z.array(
    z.object({
      task_type: z.string(),
      task_count: z.number(),
      total_input_tokens: z.number(),
      total_output_tokens: z.number(),
    }),
  ),
  usage_by_repo: z.array(
    z.object({ target_repo: z.string(), task_count: z.number() }),
  ),
  daily_usage: z.array(
    z.object({
      day: z.string(),
      calls: z.number(),
      input_tokens: z.number(),
      output_tokens: z.number(),
    }),
  ),
  /** Tool-call timings, which only the memory audit trail records. */
  latency_stats: z.array(
    z.object({
      tool: z.string(),
      call_count: z.number(),
      p50_ms: z.number().nullable(),
      p95_ms: z.number().nullable(),
      p99_ms: z.number().nullable(),
    }),
  ),
  job_runs: z.array(wireSchema(JobRunSchema, JOB_RUN_COLUMNS)),
});

/** Org-wide pipeline analytics for a period: usage, task outcomes and the per-type breakdown behind the dashboard. */
export function analyticsOverviewRoute(
  getPool: () => Pool | null,
): ServerRoute {
  return {
    method: "GET",
    path: "/api/analytics-overview",
    options: zodResponse(
      { ...bearerScope("read"), ...repoLevel("read", SPANS_REPOS) },
      AnalyticsOverviewSchema,
      {
        name: "AnalyticsOverview",
        description: "Pipeline and usage roll-ups",
      },
    ),
    handler: withPool(getPool, serveAnalyticsOverview),
  };
}

async function serveAnalyticsOverview(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  return h.response(await overviewSections(pool, readableReposOf(request)));
}

/** The dashboard's six sections. Run together: they are independent reads and the page shows all of them at once, so serialising them would make the slowest one the sum of all six. */
async function overviewSections(pool: Pool, readable: ReadableRepos) {
  const [
    summaryRows,
    usageByTaskType,
    usageByRepo,
    dailyUsage,
    latencyStats,
    jobRuns,
  ] = await overviewQueries(pool, readable);

  return {
    task_summary: summaryRows[0] ?? null,
    usage_by_task_type: usageByTaskType,
    usage_by_repo: usageByRepo,
    daily_usage: dailyUsage,
    latency_stats: latencyStats,
    job_runs: jobRuns,
  };
}

function overviewQueries(pool: Pool, readable: ReadableRepos) {
  const names = readable ? [lowerRepos(readable)] : [];
  const tasks = (sql: string) => rows(pool, sql, names);
  const calls = (sql: string) => {
    const scoped = scopeLlmCalls(sql, [], readable);

    return rows(pool, scoped.sql, scoped.params);
  };

  return Promise.all([
    tasks(taskSummarySql(readable ? "lower(target_repo) = ANY($1)" : "TRUE")),
    tasks(
      usageByTaskTypeSql(readable ? "lower(t.target_repo) = ANY($1)" : "TRUE"),
    ),
    tasks(usageByRepoSql(readable ? "lower(t.target_repo) = ANY($1)" : "TRUE")),
    calls(DAILY_USAGE_SQL),
    rows(pool, TOOL_LATENCY_SQL, []),
    rows(pool, RECENT_JOB_RUNS_SQL, []),
  ]);
}

async function rows(pool: Pool, sql: string, params: unknown[]) {
  return (await pool.query(sql, params)).rows;
}

const taskSummarySql = (scope: string) => `SELECT
          count(*) as total,
          count(*) FILTER (WHERE status = 'pr-created' OR status = 'merged') as succeeded,
          count(*) FILTER (WHERE status = 'failed') as failed,
          count(*) FILTER (WHERE status = 'pending' OR status = 'queued' OR status = 'running') as active
        FROM pipeline.tasks
        WHERE ${scope}`;

const usageByTaskTypeSql = (scope: string) => `SELECT
          t.task_type,
          count(DISTINCT t.id) as task_count,
          COALESCE(SUM(lc.input_tokens), 0) as total_input_tokens,
          COALESCE(SUM(lc.output_tokens), 0) as total_output_tokens
        FROM pipeline.tasks t
        LEFT JOIN pipeline.llm_calls lc ON lc.task_id = t.id
        WHERE ${scope}
        GROUP BY t.task_type
        ORDER BY task_count DESC`;

const usageByRepoSql = (scope: string) => `SELECT
          t.target_repo,
          count(DISTINCT t.id) as task_count
        FROM pipeline.tasks t
        WHERE t.target_repo IS NOT NULL AND ${scope}
        GROUP BY t.target_repo
        ORDER BY task_count DESC`;

const DAILY_USAGE_SQL = `SELECT
          date_trunc('day', lc.created_at)::date as day,
          count(*) as calls,
          SUM(input_tokens) as input_tokens,
          SUM(output_tokens) as output_tokens
        FROM pipeline.llm_calls lc
        WHERE lc.created_at > current_date - interval '14 days'
        GROUP BY 1
        ORDER BY 1 DESC`;

// Latency lives in memory audit metadata, not llm_calls: these are TOOL call timings, which only the audit trail records.
const TOOL_LATENCY_SQL = `SELECT
          operation as tool,
          count(*)::int as call_count,
          percentile_cont(0.50) WITHIN GROUP (ORDER BY (metadata->>'latency_ms')::numeric) as p50_ms,
          percentile_cont(0.95) WITHIN GROUP (ORDER BY (metadata->>'latency_ms')::numeric) as p95_ms,
          percentile_cont(0.99) WITHIN GROUP (ORDER BY (metadata->>'latency_ms')::numeric) as p99_ms
        FROM memory.audit_log
        WHERE metadata->>'latency_ms' IS NOT NULL
          AND created_at > now() - interval '7 days'
        GROUP BY operation
        ORDER BY call_count DESC`;

const RECENT_JOB_RUNS_SQL = `SELECT ${selectList(JOB_RUN_COLUMNS)}
        FROM pipeline.job_runs
        ORDER BY started_at DESC
        LIMIT 20`;
