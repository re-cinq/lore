// A loop task's run and node visits: Postgres first, the floor on a miss (every implementation-loop run has lived there since ADR-049).
import type { Pool } from "pg";
import {
  LOOP_LINE,
  openFloorTicketRuns,
} from "@re-cinq/lore-shared/backlog/floor-loop.js";
import type { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import type {
  FloorRunReader,
  TaskRunContext,
} from "../../../work/floor/floor-run-reader.js";
import type {
  LoopRunRow,
  LoopTaskRow,
  NodeRow,
} from "@re-cinq/lore-shared/loops/sections/implementation-loop-ticket.js";

/** The ids of the repository's open ticket runs on the floor, under either key a ticket's run has had. */
export async function ticketRunIdsOf(
  runs: Pick<FloorRuns, "every">,
): Promise<string[]> {
  return (await openFloorTicketRuns(runs)).map(({ id }) => id);
}

interface RunContext {
  taskRuns: LoopRunRow[];
  nodeRows: NodeRow[];
}

const LOOP_RUNS_SQL = `SELECT DISTINCT ON (task_id) id, task_id, status, reason, graph
       FROM pipeline.assembly_runs
      WHERE task_id = ANY($1::uuid[])
        AND blueprint_name = 'implementation-loop'
      ORDER BY task_id, created_at DESC`;

const RUN_NODES_SQL = `SELECT assembly_run_id, node_id, iteration, outcome
       FROM pipeline.station_runs
      WHERE assembly_run_id = ANY($1::uuid[])
      ORDER BY started_at`;

// Each listed task's latest loop run + node rows, two batched queries; guarded because `= ANY($1)` on an empty JS array makes Postgres guess the type and 500 on a fresh repo.
export async function fetchRunContext(
  pool: Pool,
  taskIds: readonly string[],
): Promise<RunContext> {
  if (taskIds.length === 0) {
    return { taskRuns: [], nodeRows: [] };
  }
  const { rows: taskRuns } = await pool.query<LoopRunRow>(LOOP_RUNS_SQL, [
    taskIds,
  ]);

  if (taskRuns.length === 0) {
    return { taskRuns, nodeRows: [] };
  }
  const { rows: nodeRows } = await pool.query<NodeRow>(RUN_NODES_SQL, [
    taskRuns.map((r) => r.id),
  ]);

  return { taskRuns, nodeRows };
}

/** The floor read a page of tickets takes: one walk of the loop's runs for all of them, never a run by id (`runs.get` costs seconds a run there). */
export type LoopRunReads = Pick<FloorRunReader, "taskRunContexts">;

type FloorFind = { run: LoopRunRow; nodeRows: NodeRow[] };

/** The tasks' runs and node visits read straight from the floor, for tasks Postgres has no row for: every implementation-loop run has lived there since ADR-049, and `pipeline.assembly_runs` only holds the ones Lore's own retired engine walked. Callers try Postgres first (above) and call this only for the misses, all of them in one read. */
export async function floorRunContexts(
  floor: LoopRunReads,
  repo: string,
  taskIds: readonly string[],
): Promise<Map<string, FloorFind>> {
  if (taskIds.length === 0) {
    return new Map();
  }
  const found = await floor.taskRunContexts({ repo, line: LOOP_LINE, taskIds });

  return new Map(
    [...found].map(([taskId, context]) => [taskId, loopRunOf(context, taskId)]),
  );
}

function loopRunOf(found: TaskRunContext, taskId: string): FloorFind {
  const run: LoopRunRow = {
    id: found.run.id,
    task_id: taskId,
    status: found.run.status,
    reason: found.run.reason,
    graph: found.graph,
  };

  return { run, nodeRows: found.visits.map((visit) => nodeRow(run.id, visit)) };
}

function nodeRow(
  runId: string,
  visit: { nodeId: string; iteration: number; outcome: string | null },
): NodeRow {
  return {
    assembly_run_id: runId,
    node_id: visit.nodeId,
    iteration: visit.iteration,
    outcome: visit.outcome,
  };
}

/** Every task Postgres had no run for, tried on the floor in one read; a hit is folded into `runByTask` in place and its node rows handed back for the caller to merge in. */
export async function fillFromFloor(
  floor: LoopRunReads,
  repo: string,
  missing: readonly LoopTaskRow[],
  runByTask: Map<string, LoopRunRow>,
): Promise<NodeRow[]> {
  const found = await floorRunContexts(
    floor,
    repo,
    missing.map((task) => task.id),
  );

  return [...found].flatMap(([taskId, { run, nodeRows }]) => {
    runByTask.set(taskId, run);

    return nodeRows;
  });
}
