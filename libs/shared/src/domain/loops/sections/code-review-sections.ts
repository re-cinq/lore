// The code-review loop in the shared loop sections (specs/auto-review-loop FR-L1): the repository's open pull requests by the review family's floor runs on them.
import {
  isOpenRunStatus,
  readTogether,
  recentWindow,
  type LoopRowFields,
  type LoopRun,
  type LoopRunsRead,
  type LoopSections,
  type SectionLimits,
} from "../loop-sections.js";

export const REVIEW_LINE = "code-review";
export const RECHECK_LINE = "code-review-recheck";
export const REPLY_LINE = "code-review-reply";

/** The lines a pull request's close ends, and whose runs say which sha was last judged. */
export const FLOOR_REVIEW_LINES: readonly string[] = [
  REVIEW_LINE,
  RECHECK_LINE,
  REPLY_LINE,
];

/** The review family, each line under the word the page uses for it. */
export const REVIEW_LINES: Readonly<Record<string, string>> = {
  [REVIEW_LINE]: "review",
  [RECHECK_LINE]: "re-check",
  [REPLY_LINE]: "reply",
};

/** Recently addressed rows when the page asks for no count. */
export const REVIEW_RECENT_LIMIT = 10;

/** How many of each line's newest runs the page reads: enough to find every open pull request's last review. */
const RUNS_PER_LINE = 30;

export interface ReviewRow extends LoopRowFields {
  pr_number: number | null;
  pr_url: string | null;
  /** The code-review gate skips a draft, so the page says why it is unreviewed. */
  draft: boolean;
  /** review | re-check | reply, null for a pull request no run touched. */
  line: string | null;
}

/** Code review in the shared loop sections: Current, a review run is on it; Backlog, no review has looked at it (a draft waits here until it is ready); Parked, its newest review did not pass (changes requested, or the run failed); Awaiting merge, its newest review passed; Recently addressed, the newest settled runs, whatever became of their pull requests. */
export type CodeReview = LoopSections<ReviewRow>;

/** A review-family run: the line it ran on, and the pull request number it was started with. */
export interface ReviewRun extends LoopRun {
  blueprint_name: string;
  args_pr_number: number | null;
}

export interface ReviewPull {
  number: number;
  title: string;
  url: string;
  state: string;
  draft?: boolean;
}

export interface ReviewReads {
  runs: LoopRunsRead<ReviewRun>;
  /** The repository's pull requests; only the open ones are the loop's. */
  openPulls(): Promise<readonly ReviewPull[]>;
}

export async function readCodeReview(
  reads: ReviewReads,
  limits: SectionLimits,
): Promise<CodeReview> {
  const [pulls, newestRuns] = await readTogether(
    () => reads.openPulls(),
    () => reviewRuns(reads.runs),
  );
  const open = pulls.filter((pull) => pull.state === "open");
  const olderReviews = await reviewsBeforeWindow(reads.runs, open, newestRuns);

  return reviewQueues(
    open,
    [...newestRuns, ...olderReviews],
    recentWindow(limits, REVIEW_RECENT_LIMIT),
  );
}

/** The newest runs of each review line. */
async function reviewRuns(runs: LoopRunsRead<ReviewRun>): Promise<ReviewRun[]> {
  const pages = await Promise.all(
    FLOOR_REVIEW_LINES.map((line) => runs({ line, limit: RUNS_PER_LINE })),
  );

  return pages.flat();
}

/** The review of each open pull request that no run in the window names, asked for by its subject: on a busy repository the newest thirty reviews reach back a day, and a pull request reviewed before that and not pushed since read as never reviewed (2026-10-27, the start side's #3061 on the board). */
async function reviewsBeforeWindow(
  runs: LoopRunsRead<ReviewRun>,
  pulls: readonly ReviewPull[],
  newest: readonly ReviewRun[],
): Promise<ReviewRun[]> {
  const named = new Set(newest.map((run) => run.pr_url));
  const pages = await Promise.all(
    pulls
      .filter((pull) => !named.has(pull.url))
      .map((pull) =>
        runs({ line: REVIEW_LINE, subject: `pr_url:${pull.url}`, limit: 1 }),
      ),
  );

  return pages.flat();
}

export function reviewQueues(
  pulls: readonly ReviewPull[],
  runs: readonly ReviewRun[],
  recentLimit = REVIEW_RECENT_LIMIT,
): CodeReview {
  const { open, settled } = byStatus(runs);
  const current = onePerPull(open).map((run) => runRow(run, pulls));
  const working = new Set(current.map((row) => row.pr_url));
  const waiting = pulls
    .filter((pull) => !working.has(pull.url))
    .map((pull) => pullRow(pull, settled));

  return {
    current,
    ...waitingBuckets(waiting),
    recent: recentRows(settled, working, pulls).slice(0, recentLimit),
  };
}

/** The runs newest first, split into the ones still working and the settled ones. */
function byStatus(runs: readonly ReviewRun[]) {
  const newestFirst = [...runs].sort((a, b) =>
    b.created_at.localeCompare(a.created_at),
  );

  return {
    open: newestFirst.filter((run) => isOpenRunStatus(run.status)),
    settled: newestFirst.filter((run) => !isOpenRunStatus(run.status)),
  };
}

/** An open pull request no run is working: unreviewed waits in the backlog, a passed review awaits its merge, anything else is parked on a person. */
function waitingBuckets(waiting: readonly ReviewRow[]) {
  return {
    backlog: waiting.filter((row) => row.run_id === null),
    parked: waiting.filter(
      (row) => row.run_id !== null && row.state !== "success",
    ),
    awaiting_merge: waiting.filter((row) => row.state === "success"),
  };
}

function recentRows(
  settled: readonly ReviewRun[],
  working: ReadonlySet<string | null>,
  pulls: readonly ReviewPull[],
): ReviewRow[] {
  return onePerPull(settled)
    .filter((run) => !working.has(run.pr_url))
    .map((run) => runRow(run, pulls));
}

/** The newest run per pull request; a run with no pull request keeps its own row. */
function onePerPull(runs: readonly ReviewRun[]): ReviewRun[] {
  const seen = new Set<string>();

  return runs.filter((run) => {
    if (run.pr_url === null) {
      return true;
    }
    const first = !seen.has(run.pr_url);

    seen.add(run.pr_url);

    return first;
  });
}

function runRow(run: ReviewRun, pulls: readonly ReviewPull[]): ReviewRow {
  const pull = pulls.find((p) => p.url === run.pr_url);

  return {
    ...pullIdentity(pull, run),
    line: REVIEW_LINES[run.blueprint_name] ?? run.blueprint_name,
    state: runState(run),
    run_id: run.id,
    pipeline: run.pipeline,
    created_at: run.created_at,
  };
}

/** The run's status while it is open, its outcome once settled. */
function runState(run: ReviewRun): string {
  if (isOpenRunStatus(run.status)) {
    return run.status;
  }

  return run.outcome ?? run.status;
}

function pullIdentity(
  pull: ReviewPull | undefined,
  run: Pick<ReviewRun, "args_pr_number" | "pr_url">,
): Pick<ReviewRow, "pr_number" | "pr_url" | "title" | "draft"> {
  if (pull) {
    return {
      pr_number: pull.number,
      pr_url: pull.url,
      title: pull.title,
      draft: pull.draft ?? false,
    };
  }

  return {
    pr_number: run.args_pr_number,
    pr_url: run.pr_url,
    title: titleFromRun(run),
    draft: false,
  };
}

function pullRow(pull: ReviewPull, settled: readonly ReviewRun[]): ReviewRow {
  const newest = settled.find((run) => run.pr_url === pull.url);

  if (newest) {
    return runRow(newest, [pull]);
  }

  return {
    ...pullIdentity(pull, NO_RUN),
    line: null,
    state: pull.draft ? "draft" : "unreviewed",
    run_id: null,
    pipeline: null,
    created_at: null,
  };
}

const NO_RUN = { args_pr_number: null, pr_url: null };

/** A settled run whose pull request is gone from the open list still names it. */
function titleFromRun(
  run: Pick<ReviewRun, "args_pr_number" | "pr_url">,
): string {
  const number = run.args_pr_number ?? numberInUrl(run.pr_url);

  return number ? `Pull request #${number}` : "Pull request";
}

function numberInUrl(url: string | null): string | undefined {
  return url?.split("/").pop();
}
