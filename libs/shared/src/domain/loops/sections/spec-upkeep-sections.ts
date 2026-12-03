// The spec upkeep loop in the shared loop sections: its weekly runs and the pull requests they opened.
import {
  isOpenRunStatus,
  isStoppedRun,
  readTogether,
  type LoopRowFields,
  type LoopRun,
  type LoopRunsRead,
  type LoopSections,
} from "../loop-sections.js";
import { isoDay } from "../../iso-day.js";

export const SPEC_UPKEEP_LINE = "spec-upkeep";

/** Every upkeep pull request's branch starts with it, which is how the Loops tab finds them. */
export const UPKEEP_BRANCH_PREFIX = "lore/spec-upkeep/";

/** A weekly line: a quarter's runs cover the open one and the newest settled one. */
const RUNS_READ = 12;

export interface UpkeepRow extends LoopRowFields {
  /** A run's day (`2026-10-19`), or a pull request's `#40`. */
  ref: string;
  url: string | null;
  /** Why the newest settled run stopped short; null on a working run and on a pull request's row. */
  blocked: string | null;
}

/** Spec upkeep in the shared loop sections: Current, a run is working; Backlog, always empty (the loop runs every Monday); Parked, the newest run stopped short of a pull request; Awaiting merge, its open pull request once no run works it; Recently addressed, its pull requests merged this week. */
export type SpecUpkeep = LoopSections<UpkeepRow>;

export interface SpecUpkeepPull {
  number: number;
  title: string;
  url: string;
  branch: string;
  createdAt?: string;
  mergedAt?: string;
}

export interface UpkeepQueuesInput {
  /** The line's newest runs, newest first. */
  runs: readonly LoopRun[];
  /** The repository's open pull requests; only those on an upkeep branch are the loop's. */
  open: readonly SpecUpkeepPull[];
  /** The repository's pull requests merged this week. */
  merged: readonly SpecUpkeepPull[];
}

export interface UpkeepReads {
  runs: LoopRunsRead;
  openPulls(): Promise<readonly SpecUpkeepPull[]>;
  mergedThisWeek(): Promise<readonly SpecUpkeepPull[]>;
}

export async function readSpecUpkeep(reads: UpkeepReads): Promise<SpecUpkeep> {
  const [runs, open, merged] = await readTogether(
    () => reads.runs({ line: SPEC_UPKEEP_LINE, limit: RUNS_READ }),
    () => reads.openPulls(),
    () => reads.mergedThisWeek(),
  );

  return upkeepQueues({ runs, open, merged });
}

export function upkeepQueues(input: UpkeepQueuesInput): SpecUpkeep {
  const working = input.runs.filter((run) => isOpenRunStatus(run.status));
  const open = input.open.filter(onUpkeepBranch);
  const merged = input.merged.filter(onUpkeepBranch);

  return {
    current: working.map(runRow),
    backlog: [],
    parked: stoppedRun(input.runs).map(runRow),
    awaiting_merge:
      working.length > 0 ? [] : open.map((pull) => pullRow(pull, "open")),
    recent: merged.map((pull) => pullRow(pull, "merged")),
  };
}

function onUpkeepBranch(pull: SpecUpkeepPull): boolean {
  return pull.branch.startsWith(UPKEEP_BRANCH_PREFIX);
}

/** Only the newest settled run speaks for the loop: an older failure a later run made up for is history. */
function stoppedRun(runs: readonly LoopRun[]): LoopRun[] {
  const newest = runs.find((run) => !isOpenRunStatus(run.status));

  return newest && isStoppedRun(newest) ? [newest] : [];
}

function runRow(run: LoopRun): UpkeepRow {
  return {
    ref: isoDay(run.created_at),
    url: run.pr_url,
    title: "Spec upkeep",
    state: run.status,
    blocked: isStoppedRun(run) ? run.reason : null,
    run_id: run.id,
    pipeline: run.pipeline,
    created_at: run.created_at,
  };
}

function pullRow(pull: SpecUpkeepPull, state: string): UpkeepRow {
  return {
    ref: `#${pull.number}`,
    url: pull.url,
    title: pull.title,
    state,
    blocked: null,
    run_id: null,
    pipeline: null,
    created_at: pull.mergedAt ?? pull.createdAt ?? null,
  };
}
