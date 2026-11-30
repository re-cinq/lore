// Remembers why each settled auto-merge run ended, so the tick asks the floor once per run rather than once per tick.
import {
  failedOutsidePull,
  type ApproveVisit,
} from "@re-cinq/lore-shared/loops/merge-outside-failure.js";
import type { SettledRun } from "./auto-merge-tick.js";

/** The node whose report says why an attempt failed: the run itself settles as a success whichever edge reached `done`, and carries no reason. */
const APPROVE_NODE = "approve";

/** How many judged runs a reader remembers before it forgets them all. */
const REMEMBERED_RUNS = 1000;

/** The floor's read of one run's visits at one node. */
type VisitsRead = (query: {
  run: string;
  node: string;
}) => Promise<readonly ApproveVisit[]>;

/** Answers `failedOutsidePull` for a settled run, reading its approve visits from the floor once: a settled run's visits no longer change. A run that settles a second time (a station run again) is read again, and a read that failed is not remembered. */
export function outsideFailureReader(
  approveVisits: VisitsRead,
  limit = REMEMBERED_RUNS,
): (run: SettledRun) => Promise<boolean> {
  const judged = new Map<string, boolean>();

  return async (run) => {
    const key = `${run.id}@${run.finishedAt}`;
    const known = judged.get(key);

    if (known !== undefined) {
      return known;
    }
    const answer = failedOutsidePull(
      await approveVisits({ run: run.id, node: APPROVE_NODE }),
    );

    remember(judged, limit, [key, answer]);

    return answer;
  };
}

function remember(
  judged: Map<string, boolean>,
  limit: number,
  [key, answer]: [string, boolean],
): void {
  if (judged.size >= limit) {
    judged.clear();
  }
  judged.set(key, answer);
}
