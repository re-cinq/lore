// The merge line's run store when the external floor walks it (specs/external-floor FR10): the same three questions `startMergeLine` asks of Postgres, answered by the floor.
import {
  scheduleStart,
  valueItem,
} from "@re-cinq/lore-shared/floor/floor-items.js";
import type { RunsOf } from "@re-cinq/lore-shared/project/runs/runs.js";
import { isOpen } from "@re-cinq/lore-shared/review/floor-review-runs.js";
import type { StartMergeLineDeps } from "./start-merge-line.js";

export const MERGE_LINE = "merge";

export function floorMergeLinePorts(
  runsOf: RunsOf<"page" | "start">,
): StartMergeLineDeps {
  return {
    findOpenBySubject: async (repo, subjectKey) =>
      (await mergeRunsOf(runsOf, repo, subjectKey)).find(isOpen) ?? null,
    countBySubject: async (repo, subjectKey) =>
      (await mergeRunsOf(runsOf, repo, subjectKey)).length,
    start: async ({ repo, taskId }) =>
      (
        await (
          await runsOf(repo)
        ).start(MERGE_LINE, {
          startItems: { task_id: valueItem(taskId), ...scheduleStart() },
        })
      ).run.id,
  };
}

/** Every merge run the floor holds for the task, open or settled. */
async function mergeRunsOf(
  runsOf: RunsOf<"page">,
  repo: string,
  subjectKey: string,
) {
  const { items: runs } = await (
    await runsOf(repo)
  ).page({
    line: MERGE_LINE,
    subject: floorSubject(subjectKey),
  });

  return runs;
}

const LORE_SUBJECT_PREFIX = /^merge:/;

/** The floor keys a run `<argument>:<value>` for the argument its line marks as the subject, so Lore's `merge:<task>` is `task_id:<task>` there. */
function floorSubject(subjectKey: string): string {
  return subjectKey.replace(LORE_SUBJECT_PREFIX, "task_id:");
}
