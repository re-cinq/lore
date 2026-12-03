// The auto-merge loop's sections read: the open pull requests code review passed, the loop's runs on them, what blocks each, and the week's merges. It sits beside Loops rather than with the other loops' readers in domain because it reads Lore's review verdict through the check-run helpers of the pull requests port.
import { autoMergeMinAgeHours } from "../../../domain/loops/loop-enabled.js";
import {
  readTogether,
  recentWindow,
  type LoopRun,
  type LoopRunsRead,
  type SectionReadWindow,
} from "../../../domain/loops/loop-sections.js";
import { mergeCandidate } from "../../../domain/loops/merge-candidate.js";
import {
  AUTO_MERGE_LINE,
  mergeQueues,
  MERGE_RECENT_LIMIT,
  type AutoMerge,
  type MergePull,
  type MergeBlock,
} from "../../../domain/loops/sections/auto-merge-sections.js";
import { loreReviewVerdict } from "../pulls/check-runs.js";
import type { CheckRun, PullRef } from "../pulls/pull-requests-port.js";

/** How many of the loop's newest runs the board reads: enough to cover every open pull request and the week's merges. */
const RUNS_READ = 50;

export interface MergeReads {
  runs: LoopRunsRead;
  /** The repository's pull requests; only the loop's candidates are read further. */
  openPulls(): Promise<readonly PullRef[]>;
  mergedThisWeek(): Promise<readonly MergePull[]>;
  checksOf(sha: string): Promise<readonly CheckRun[]>;
  /** What blocks each open pull request Lore watches. */
  blocks(): Promise<readonly MergeBlock[]>;
  /** The repository's settings, where the loop's minimum age is kept. */
  settings(): Promise<unknown>;
}

export async function readAutoMerge(
  reads: MergeReads,
  { fullName, now, limits }: SectionReadWindow,
): Promise<AutoMerge> {
  const board = await readBoard(reads);
  const open = board.pulls.filter((pull) => mergeCandidate(pull, fullName));

  return mergeQueues({
    open,
    reviewed: await reviewedPulls(reads, open, board.runs),
    runs: board.runs,
    merged: board.merged,
    blocks: board.blocks,
    minAgeHours: autoMergeMinAgeHours(board.settings),
    now: now.getTime(),
    recentLimit: recentWindow(limits, MERGE_RECENT_LIMIT),
  });
}

async function readBoard(reads: MergeReads) {
  const [pulls, merged, blocks, runs, settings] = await readTogether(
    () => reads.openPulls(),
    () => reads.mergedThisWeek(),
    () => reads.blocks(),
    () => reads.runs({ line: AUTO_MERGE_LINE, limit: RUNS_READ }),
    () => reads.settings(),
  );

  return { pulls, merged, blocks, runs, settings };
}

/** The open pull requests Lore's review stands approved on, read from the check it publishes on each head; only those no loop run has taken are asked, since a run's own state speaks for the rest. */
async function reviewedPulls(
  reads: Pick<MergeReads, "checksOf">,
  pulls: readonly PullRef[],
  runs: readonly LoopRun[],
): Promise<Set<number>> {
  const worked = new Set(runs.map((run) => run.pr_url));
  const open = pulls.filter((pull) => !worked.has(pull.url));
  const verdicts = await Promise.all(
    open.map(async (pull) =>
      pull.headSha
        ? loreReviewVerdict(await reads.checksOf(pull.headSha))
        : "none",
    ),
  );

  return new Set(
    open
      .filter((_, i) => verdicts[i] === "approved")
      .map((pull) => pull.number),
  );
}
