import type { Pool } from "pg";
import {
  lowerRepos,
  queryScopedCalls,
  type ReadableRepos,
} from "./readable-scope.js";

// Org-wide pipeline analytics for one time window; SQL moved from lore_get_analytics MCP tool (ADR-032).
export const ANALYTICS_PERIODS = ["today", "week", "month", "all"] as const;

export type AnalyticsPeriod = (typeof ANALYTICS_PERIODS)[number];

const PERIOD_FILTERS: Record<AnalyticsPeriod, string> = {
  today: "created_at > current_date",
  week: "created_at > date_trunc('week', current_date)",
  month: "created_at > date_trunc('month', current_date)",
  all: "TRUE",
};

export interface PipelineAnalytics {
  period: AnalyticsPeriod;
  usage: { llm_calls: number; input_tokens: number; output_tokens: number };
  tasks: { total: number; succeeded: number; failed: number };
  /** `tasks` stays a numeric string here — it is a raw pg bigint. */
  by_type: { task_type: string; tasks: string }[];
}

export async function pipelineAnalytics(
  pool: Pool,
  period: AnalyticsPeriod,
  readable: ReadableRepos = null,
): Promise<PipelineAnalytics> {
  const periodFilter = PERIOD_FILTERS[period];
  const taskFilter = readable
    ? `${periodFilter} AND lower(target_repo) = ANY($1)`
    : periodFilter;
  const taskParams = readable ? [lowerRepos(readable)] : [];
  const [usage, tasks, byType] = await Promise.all([
    readUsage(pool, periodFilter, readable),
    readTaskCounts(pool, taskFilter, taskParams),
    readCountsByType(pool, taskFilter, taskParams),
  ]);

  return { period, usage, tasks, by_type: byType };
}

/** Token totals for the period. Parsed here rather than cast in SQL: pg returns these as strings because a count can outgrow a JS number, and the API contract is a number. */
async function readUsage(
  pool: Pool,
  periodFilter: string,
  readable: ReadableRepos,
) {
  const { rows } = await queryScopedCalls<
    Record<"calls" | "input_tokens" | "output_tokens", string>
  >(
    pool,
    `SELECT count(*) as calls, COALESCE(SUM(input_tokens), 0) as input_tokens, COALESCE(SUM(output_tokens), 0) as output_tokens FROM pipeline.llm_calls WHERE ${periodFilter}`,
    [],
    readable,
  );

  return {
    llm_calls: parseInt(rows[0].calls),
    input_tokens: parseInt(rows[0].input_tokens),
    output_tokens: parseInt(rows[0].output_tokens),
  };
}

/** Task outcomes for the period. `pr-created` and `merged` both count as SUCCEEDED: a task that opened a PR did its job, whether or not a human has merged it yet. */
async function readTaskCounts(
  pool: Pool,
  periodFilter: string,
  params: unknown[],
) {
  const { rows } = await pool.query<{
    total: string;
    succeeded: string;
    failed: string;
  }>(
    `SELECT count(*) as total, count(*) FILTER (WHERE status IN ('pr-created', 'merged')) as succeeded, count(*) FILTER (WHERE status = 'failed') as failed FROM pipeline.tasks WHERE ${periodFilter}`,
    params,
  );

  return {
    total: parseInt(rows[0].total),
    succeeded: parseInt(rows[0].succeeded),
    failed: parseInt(rows[0].failed),
  };
}

/** Task volume per type, busiest first — the by-type table is read top-down and only the head matters. */
async function readCountsByType(
  pool: Pool,
  periodFilter: string,
  params: unknown[],
) {
  const { rows } = await pool.query<{ task_type: string; tasks: string }>(
    `SELECT t.task_type, count(DISTINCT t.id) as tasks FROM pipeline.tasks t WHERE ${periodFilter} GROUP BY t.task_type ORDER BY tasks DESC`,
    params,
  );

  return rows;
}
