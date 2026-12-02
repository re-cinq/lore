// Finding many tasks' runs on one line of a repository in a single walk of the floor's list, newest first.
import type { RunView } from "@re-cinq/floor-client";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import type { RunsPort } from "@re-cinq/lore-shared/project/runs/runs-port.js";
import { startValueOf } from "@re-cinq/lore-shared/floor/run-start-items.js";

/** Which tasks' runs to find, on which line of which repository. */
export interface TaskRunsAsk {
  repo: string;
  line: string;
  taskIds: readonly string[];
}

const PAGE_SIZE = 50;

/** Each wanted task's newest run, walking the line's list page by page until every task is found or the list ends. */
export async function newestRunPerTask(
  floor: RunsPort,
  { repo, line, taskIds }: TaskRunsAsk,
): Promise<Map<string, RunView>> {
  const runs = new FloorRuns(repo, floor);
  const wanted = new Set(taskIds);
  const found = new Map<string, RunView>();
  let cursor: string | null | undefined;

  while (found.size < wanted.size && cursor !== null) {
    const listed = await runs.page(
      { line },
      { limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) },
    );

    keepNewest(listed.items, wanted, found);
    cursor = listed.nextCursor || null;
  }

  return found;
}

/** The first run of each wanted task in a newest-first page is its newest; a later page cannot replace it. */
function keepNewest(
  runs: readonly RunView[],
  wanted: ReadonlySet<string>,
  found: Map<string, RunView>,
): void {
  for (const run of runs) {
    const taskId = startValueOf(run, "task_id");

    if (taskId && wanted.has(taskId) && !found.has(taskId)) {
      found.set(taskId, run);
    }
  }
}
