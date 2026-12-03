// The sections every loop's read answers (specs/implementation-loop FR9), so the Loops tab joins them by name: work a run is on now, work waiting, work parked on a person, work awaiting its merge, and work recently done.

/** One node of a run, in graph order: the mini pipeline's dot. */
export interface PipelineNode {
  node_id: string;
  /** success | failed | changes_requested | stalled | running | waiting | pending */
  state: string;
}

/** What every loop's row carries besides its own reference: its state, the open run on it with that run's stages, and when it was opened. */
export interface LoopRowFields {
  title: string;
  state: string;
  run_id: string | null;
  pipeline: PipelineNode[] | null;
  created_at: string | null;
}

export interface LoopSections<Row> {
  current: Row[];
  backlog: Row[];
  parked: Row[];
  awaiting_merge: Row[];
  recent: Row[];
}

/** A floor run as a loop's sections read it: the fields of the run list's row they use. */
export interface LoopRun {
  id: string;
  subject_key: string | null;
  status: string;
  outcome: string | null;
  reason: string | null;
  created_at: string;
  pr_url: string | null;
  pipeline: PipelineNode[];
}

export interface LoopRunsQuery {
  line: string;
  limit: number;
  /** Only the runs keyed on this subject, `pr_url:<url>` for one pull request's. */
  subject?: string;
}

/** The newest runs of one line on the repository, newest first. */
export type LoopRunsRead<Run extends LoopRun = LoopRun> = (
  query: LoopRunsQuery,
) => Promise<readonly Run[]>;

/** Starts every read at once and answers all of them; a read that throws before it hands back a promise rejects like one that fails later, so no read already started is left unawaited. */
export function readTogether<Results extends unknown[]>(
  ...reads: { [Index in keyof Results]: () => Promise<Results[Index]> }
): Promise<Results> {
  return Promise.all(reads.map(async (read) => read())) as Promise<Results>;
}

/** A run's statuses while it still works: queued, or running. */
export const OPEN_RUN_STATUSES: readonly string[] = ["queued", "running"];

export function isOpenRunStatus(status: string): boolean {
  return OPEN_RUN_STATUSES.includes(status);
}

/** A run that settled short of success: what a loop parks, with the run's reason. */
export function isStoppedRun(
  run: Pick<LoopRun, "status" | "outcome">,
): boolean {
  return !isOpenRunStatus(run.status) && run.outcome !== "success";
}

/** The sections the Loops tab shows a few rows of at a time; Current always shows every row. */
export const LIMITED_SECTIONS = [
  "backlog",
  "parked",
  "awaiting_merge",
  "recent",
] as const;

export type LimitedSection = (typeof LIMITED_SECTIONS)[number];

/** How many rows of each section the page shows, `?recent=5&backlog=10`; a section with none named is answered whole. */
export type SectionLimits = Partial<Record<LimitedSection, number>>;

/** Each limited section cut to one row more than its limit, so the page can tell that there is more without being sent all of it. Current is never cut. */
export function capSections<
  Sections extends Record<LimitedSection, readonly unknown[]>,
>(sections: Sections, limits: SectionLimits): Sections {
  const capped = { ...sections };

  for (const key of LIMITED_SECTIONS) {
    const limit = limits[key];

    if (limit !== undefined) {
      capped[key] = sections[key].slice(0, limit + 1) as Sections[typeof key];
    }
  }

  return capped;
}

/** What a loop's sections read is measured against: its repository, the time its windows count back from, and the page's row counts. */
export interface SectionReadWindow {
  fullName: string;
  now: Date;
  limits: SectionLimits;
}

/** How many Recently addressed rows a loop gathers: its own default, or the page's count and the one row past it that says there is more. */
export function recentWindow(limits: SectionLimits, fallback: number): number {
  return limits.recent === undefined
    ? fallback
    : Math.max(fallback, limits.recent + 1);
}
