import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { rankingCriteriaFor, type Project } from "@re-cinq/lore-shared";
import { selectList } from "@re-cinq/lore-shared/lib/row.js";
import { floorConfigured } from "@re-cinq/lore-shared/floor/floor-client.js";
import {
  LOOP_TASK_COLUMNS,
  type LoopTaskRow,
} from "@re-cinq/lore-shared/loops/sections/implementation-loop-ticket.js";
import type {
  ImplementationLoop,
  ImplementationLoopReads,
  LoopTasksQuery,
  RunIndex,
} from "@re-cinq/lore-shared/loops/sections/implementation-loop-sections.js";
import {
  capSections,
  type SectionLimits,
} from "@re-cinq/lore-shared/loops/loop-sections.js";
import { projectFor, runsOf } from "../../../outbound/project-boot.js";
import { floorRunReader } from "../../../work/floor/floor-backed-runs.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodValidate } from "../../http/zod-validate.js";
import { zodResponse } from "../../http/zod-response.js";
import { ImplementationLoopSchema } from "./backlog-schema.js";
import {
  fetchRunContext,
  fillFromFloor,
  ticketRunIdsOf,
} from "./backlog-run-context.js";
import { withPool } from "../with-pool.js";
import { onboardingOf, readRepoRow, type RepoRead } from "./backlog-repo.js";
import { SectionLimitsQuery } from "../loops/loop-sections.js";
import {
  queuedIssuesReader,
  type QueuedIssues,
} from "./backlog-queued-issues.js";

// The backlog loop's repo surface (FR10): GET returns the switch state, current, queue and recent tickets. The switch itself is flipped at PUT /api/repos/{owner}/{repo}/loops/implementation (routes/loops).

const PATH = "/api/repos/{owner}/{repo}/implementation-loop";

const repoOf = (p: Record<string, string>) => `${p.owner}/${p.repo}`;

export function implementationLoopRoutes(
  getPool: () => Pool | null,
): ServerRoute[] {
  return [readBacklogRoute(getPool, queuedIssuesReader())];
}

const BACKLOG_OPTIONS = zodResponse(
  {
    ...bearerScope("read"),
    ...repoLevel("read"),
    validate: { query: zodValidate(SectionLimitsQuery) },
  },
  ImplementationLoopSchema,
  {
    name: "ImplementationLoop",
    description:
      "The repo's backlog loop: toggle state, the ticket being worked, the ordered queue, and recently addressed tickets.",
  },
);

function readBacklogRoute(
  getPool: () => Pool | null,
  queuedIssues: QueuedIssues,
): ServerRoute {
  return {
    method: "GET",
    path: PATH,
    options: BACKLOG_OPTIONS,
    handler: withPool(getPool, (pool, request, h) =>
      serveReadBacklog({ pool, queuedIssues }, request, h),
    ),
  };
}

/** What a backlog read is served from: the database, and the route's cache of queued issues. */
interface BacklogReads {
  pool: Pool;
  queuedIssues: QueuedIssues;
}

async function serveReadBacklog(
  reads: BacklogReads,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const repo = repoOf(request.params);
  const limits = request.query as SectionLimits;
  const read = await readRepoRow(reads.pool, repo);
  const project = await projectFor(repo);
  const loop = await project.loops.sections(
    "implementation",
    implementationReads({ reads, repo, project, read }),
    { limits },
  );

  return h.response(backlogBody(read, loop, limits)).code(200);
}

/** The wire keeps the queue under `next`, the name the page read before every loop answered the same sections. */
function backlogBody(
  read: RepoRead,
  { current_run_ids, ...sections }: ImplementationLoop,
  limits: SectionLimits,
) {
  const { backlog, ...capped } = capSections(sections, limits);

  return {
    enabled: resolveEnabled(read.repo.settings),
    current_run_id: current_run_ids.at(0) ?? null,
    current_run_ids,
    onboarding: onboardingOf(read),
    ...capped,
    next: backlog,
  };
}

interface BoundReads {
  reads: BacklogReads;
  repo: string;
  project: Project;
  read: RepoRead;
}

/** The implementation loop's reads bound to one repository: its cached issues, its tasks and runs in Postgres, and the floor for the runs Postgres never held. */
function implementationReads({
  reads,
  repo,
  project,
  read,
}: BoundReads): ImplementationLoopReads {
  return {
    criteria: rankingCriteriaFor(read.repo.settings),
    openIssues: () => reads.queuedIssues(repo, project.issues),
    loopTasks: (query) => readLoopTasks(reads.pool, repo, query),
    issues: project.issues,
    openPullBranches: async () =>
      (await project.pulls.list())
        .filter((pr) => pr.draft !== true)
        .map((pr) => pr.branch),
    currentRunIds: () => readCurrentRunIds(reads.pool, repo),
    runIndex: (taskRows) => readRunIndex(reads.pool, repo, taskRows),
  };
}

const LOOP_TASKS_SQL = `WITH loop AS (
       SELECT ${selectList(LOOP_TASK_COLUMNS)}
         FROM pipeline.tasks
        WHERE target_repo = $1 AND task_type = 'implementation-loop'
     )
     (SELECT * FROM loop ORDER BY created_at DESC LIMIT $2)
     UNION
     (SELECT DISTINCT ON (issue_number) * FROM loop
       WHERE issue_number = ANY($3::int[])
       ORDER BY issue_number, created_at DESC)
     ORDER BY created_at DESC`;

/** The loop's own tasks, newest first: TWICE the recent cap, since the open ones are filtered out to build the "recent" list and without the headroom a repo with several in flight would show a short one, and beside them the newest task of every open issue, however old. A settled task holding its ticket through an open pull request fell out of the newest 20 on re-cinq/Otto, and the board listed its ticket as queued while the loop skipped it. */
async function readLoopTasks(
  pool: Pool,
  repo: string,
  { recentLimit, openIssueNumbers }: LoopTasksQuery,
): Promise<LoopTaskRow[]> {
  const { rows } = await pool.query<LoopTaskRow>(LOOP_TASKS_SQL, [
    repo,
    recentLimit * 2,
    openIssueNumbers,
  ]);

  return rows;
}

function resolveEnabled(settings: Record<string, unknown> | null): boolean {
  const loop = (
    settings as { implementation_loop?: { enabled?: unknown } } | null
  )?.implementation_loop;

  return loop?.enabled === true;
}

/** The runs driving this repo's backlog: every open ticket run. Postgres only ever held one, for Lore's own retired engine (ADR-049), so the open runs today are the floor's. */
async function readCurrentRunIds(pool: Pool, repo: string): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM pipeline.assembly_runs
          WHERE repo = $1 AND subject_key = 'backlog'
            AND status IN ('queued', 'running')
          ORDER BY created_at DESC LIMIT 1`,
    [repo],
  );
  const legacyIds = rows.map(({ id }) => id);

  return floorConfigured()
    ? [...legacyIds, ...(await ticketRunIdsOf(await runsOf(repo)))]
    : legacyIds;
}

// Last, and in this order: the node read is scoped to the task ids above, and the run lookup shares its cursor. A task the Postgres read found nothing for is tried on the floor instead (FR17/ADR-049): every implementation-loop run has lived there since the external-floor cutover.
async function readRunIndex(
  pool: Pool,
  repo: string,
  taskRows: readonly LoopTaskRow[],
): Promise<RunIndex> {
  const { taskRuns, nodeRows } = await fetchRunContext(
    pool,
    taskRows.map((t) => t.id),
  );
  const runByTask = new Map(taskRuns.map((r) => [r.task_id, r] as const));
  const missing = taskRows.filter((t) => !runByTask.has(t.id));
  const extraNodeRows = floorConfigured()
    ? await fillFromFloor(floorRunReader(), repo, missing, runByTask)
    : [];

  return { runByTask, nodeRows: [...nodeRows, ...extraNodeRows] };
}
