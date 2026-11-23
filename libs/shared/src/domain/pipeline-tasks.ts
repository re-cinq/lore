import type { PgPool } from "./memory-store-types.js";
import type { PipelineTask } from "./types.js";

/** Pipeline-task CRUD over pipeline.tasks/pipeline.task_events; relocated from mcp-server/src/pipeline.ts so the SQL lives once, pool-based since these are cross-repo. */

// Trust-level task-type gating lives in pipeline-task-trust.ts, re-exported for import-path back-compat.
export {
  TRUST_LEVELS,
  enforceTrustAllowsTaskType,
} from "./pipeline-task-trust.js";

// Core CRUD (create/get/record-event/update-status) lives in pipeline-task-core.ts, re-exported for import-path back-compat.
export {
  createTask,
  getTask,
  recordEvent,
  updateTaskStatus,
  type CreateTaskInput,
  type CreatedTask,
  type RetriedTask,
  type PipelineTaskRow,
  type StatusTransition,
} from "./pipeline-task-core.js";

/** The 10-column projection `listTasks` selects, named from the wire type. */
export type TaskListRow = Pick<
  PipelineTask,
  | "id"
  | "description"
  | "task_type"
  | "status"
  | "target_repo"
  | "agent_id"
  | "pr_url"
  | "created_by"
  | "created_at"
  | "updated_at"
>;

export function listTasks(
  pool: PgPool,
  status?: string,
  limit = 50,
  offset = 0,
): Promise<{ tasks: TaskListRow[]; total: number }> {
  return listTasksIn(pool, { status }, { limit, offset });
}

/** Which tasks a list covers: one status, and/or only the repositories a person can read (null = every repository). */
export interface TaskScope {
  status?: string;
  readableRepos?: string[] | null;
}

/** A page of the tasks inside `scope`, newest first. */
export async function listTasksIn(
  pool: PgPool,
  scope: TaskScope,
  page: { limit: number; offset: number },
): Promise<{ tasks: TaskListRow[]; total: number }> {
  const { where, params: filter } = scopeFilter(scope);
  const params = [...filter];
  const limitIdx = params.push(page.limit);
  const offsetIdx = params.push(page.offset);
  const { rows } = await pool.query<TaskListRow>(
    listTasksSql(where, limitIdx, offsetIdx),
    params,
  );
  const total = await countTasks(pool, where, filter);

  return { tasks: rows, total };
}

/** The WHERE clause and its parameters for a scope; placeholder numbers follow the order the conditions are added. */
function scopeFilter(scope: TaskScope): { where: string; params: unknown[] } {
  const params: unknown[] = [];
  const conditions: string[] = [];

  if (scope.status) {
    conditions.push(`status = $${params.push(scope.status)}`);
  }

  if (scope.readableRepos) {
    const names = scope.readableRepos.map((name) => name.toLowerCase());

    conditions.push(`lower(target_repo) = ANY($${params.push(names)})`);
  }

  return {
    where: conditions.length ? `WHERE ${conditions.join(" AND ")}` : "",
    params,
  };
}

/** The page projection; LIMIT/OFFSET placeholder positions shift with the optional filters, so they are passed in rather than hardcoded. */
function listTasksSql(
  where: string,
  limitIdx: number,
  offsetIdx: number,
): string {
  return `SELECT id, description, task_type, status, target_repo, agent_id, pr_url, created_by, created_at, updated_at
     FROM pipeline.tasks ${where}
     ORDER BY created_at DESC
     LIMIT $${limitIdx} OFFSET $${offsetIdx}`;
}

/** Total matching rows under the same WHERE clause, for the page's pagination. */
async function countTasks(
  pool: PgPool,
  where: string,
  filter: unknown[],
): Promise<number> {
  const { rows } = await pool.query(
    `SELECT count(*)::int as total FROM pipeline.tasks ${where}`,
    filter,
  );

  return rows[0].total as number;
}

// Status-column mutation (ALLOWED_TASK_COLUMNS/setTaskStatus/setTaskStatusIf) lives in pipeline-task-status.ts, re-exported for import-path back-compat.
export {
  ALLOWED_TASK_COLUMNS,
  setTaskStatus,
  setTaskStatusIf,
} from "./pipeline-task-status.js";

// Task lifecycle actions (retry/cancel/escalate/mark-merged) live in pipeline-task-actions.ts, re-exported for import-path back-compat.
export {
  retryTask,
  cancelTask,
  escalateTask,
  markTaskMerged,
} from "./pipeline-task-actions.js";
