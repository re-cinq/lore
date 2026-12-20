// First-pass yield on a merged loop pull request: passed only when the ticket took one run, no test-review send-back, no CI fix, no review fix, and no request for changes.
import { issueNumberFromLoopBranch } from "@re-cinq/lore-shared/backlog/loop-merge-success.js";
import { recordTicketFirstPass } from "@re-cinq/lore-shared/otel/metrics.js";
import type { PullRequests } from "@re-cinq/lore-shared/project/pulls/pull-requests.js";
import type { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";

/** What the first-pass check reads of a repository: its floor runs and its pull request reviews. */
export interface FirstPassReads {
  runs: Pick<FloorRuns, "every" | "visits">;
  pulls: Pick<PullRequests, "listReviews">;
}

export interface FirstPassPull {
  repo: string;
  branch: string;
  prNumber: number | undefined;
  lineHash?: string;
}

const FIRST_PASS_LINE = "implementation-loop";

export function firstPassReadsOf(
  project: Partial<FirstPassReads>,
): FirstPassReads | undefined {
  return project.runs && project.pulls
    ? { runs: project.runs, pulls: project.pulls }
    : undefined;
}

/** Unknown is not a pass: a failed or empty lookup records nothing, and never blocks the settle. */
export async function recordMergedFirstPass(
  readFor: ((repo: string) => Promise<FirstPassReads | undefined>) | undefined,
  pull: FirstPassPull,
): Promise<void> {
  if (!readFor || pull.prNumber === undefined) {
    return;
  }

  try {
    await tryRecordFirstPass(readFor, pull, pull.prNumber);
  } catch (error) {
    console.warn(
      `[stations] loop-merge: first pass of ${pull.repo} ${pull.branch}: ${String(error)}`,
    );
  }
}

async function tryRecordFirstPass(
  readFor: (repo: string) => Promise<FirstPassReads | undefined>,
  pull: FirstPassPull,
  prNumber: number,
): Promise<void> {
  const issue = issueNumberFromLoopBranch(pull.branch);

  if (issue === null) {
    return;
  }
  const reads = await readFor(pull.repo);

  if (!reads) {
    return;
  }
  const passed = await firstPassed(reads, issue, prNumber);

  if (passed !== undefined) {
    recordTicketFirstPass(pull.repo, { passed, lineHash: pull.lineHash });
  }
}

async function firstPassed(
  reads: FirstPassReads,
  issue: number,
  prNumber: number,
): Promise<boolean | undefined> {
  const runs = await loopRunsForChange(reads.runs, issue, prNumber);

  if (runs.length === 0) {
    return undefined;
  }
  const reviews = await reads.pulls.listReviews(prNumber);
  const visits = (
    await Promise.all(runs.map((run) => reads.runs.visits(run.id)))
  ).flat();

  return (
    runs.length === 1 &&
    !reviews.some((review) => review.state === "CHANGES_REQUESTED") &&
    !visits.some(hadSendBackOrFix)
  );
}

async function loopRunsForChange(
  runs: Pick<FloorRuns, "every">,
  issue: number,
  prNumber: number,
) {
  const ticketRuns = await runs.every({
    line: FIRST_PASS_LINE,
    subject: `backlog:ticket-${issue}`,
  });

  if (ticketRuns.length === 0) {
    return [];
  }
  const upkeepRuns = await runs.every({
    line: FIRST_PASS_LINE,
    subject: `backlog:upkeep-${prNumber}`,
  });

  return [...ticketRuns, ...upkeepRuns];
}

function hadSendBackOrFix(visit: {
  nodeId: string;
  report: { outcome: string } | null;
}): boolean {
  return (
    visit.nodeId === "fix-ci" ||
    visit.nodeId === "fix-review" ||
    (visit.nodeId === "test-review" &&
      visit.report?.outcome === "changes_requested")
  );
}
