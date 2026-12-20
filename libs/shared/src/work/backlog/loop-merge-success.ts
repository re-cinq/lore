// A merged pull request is the loop's own definition of success, whoever merged it: a ticket the run left blocked or still open on the floor must not stay that way once a human has already closed out the work by merging its branch.
import { recordLoopTicket } from "../../outbound/otel/metrics.js";
import { LORE_BLOCKED_LABEL } from "../../domain/backlog/labels.js";
import { linkedIssueNumber } from "../../domain/pr-body.js";
import type { TaskTransitionDeps } from "./task-transition-deps.js";

const LOOP_BRANCH_ISSUE = /^lore\/implementation-loop\/issue-(\d+)$/;

/** The backlog issue a loop ticket's branch is named after, or null for any other branch. */
export function issueNumberFromLoopBranch(branch: string): number | null {
  const match = LOOP_BRANCH_ISSUE.exec(branch);

  return match ? Number(match[1]) : null;
}

export interface LoopTask {
  id: string;
  status: string;
}

/** What the caller knows of the merge: the pull request's body, and the line version the ticket was worked on. */
export interface MergedWork {
  prBody?: string | null;
  lineHash?: string;
}

export interface MergeSuccessDeps {
  tasks: TaskTransitionDeps & {
    /** The newest loop task for the issue, any status — a `failed` (loop-reap'd) or `completed` (parked at `await-pr`) task is exactly the kind a human merging the branch by hand should be able to settle. */
    latestLoopTaskByIssue(
      repo: string,
      issueNumber: number,
    ): Promise<LoopTask | null>;
  };
  comment(repo: string, issueNumber: number, body: string): Promise<void>;
  removeLabel(repo: string, issueNumber: number, label: string): Promise<void>;
  closeIssue(repo: string, issueNumber: number): Promise<void>;
  emitTick(repo: string): Promise<void>;
}

/** Settles a loop ticket's task as merged once its branch's pull request merges and closes its issue. It leaves the floor run alone: the run waits at `await-pr` and the pr-ready-check sweep resumes it with success. */
export async function settleMergedLoopTicket(
  deps: MergeSuccessDeps,
  repo: string,
  branch: string,
  work: MergedWork = {},
): Promise<string> {
  const issueNumber = issueNumberFromLoopBranch(branch);

  if (issueNumber === null) {
    return "not a loop branch";
  }
  const task = await deps.tasks.latestLoopTaskByIssue(repo, issueNumber);

  if (!task) {
    return "no task for this issue";
  }

  if (task.status === "merged") {
    return "task already settled";
  }

  return markMerged(deps, repo, issueNumber, { task, ...work });
}

async function markMerged(
  deps: MergeSuccessDeps,
  repo: string,
  issueNumber: number,
  opts: { task: LoopTask } & MergedWork,
): Promise<string> {
  const { task, prBody, lineHash } = opts;
  const won = await deps.tasks.setStatusIf(task.id, task.status, "merged");

  if (!won) {
    return "lost the status race";
  }
  await recordTaskMerged(deps, repo, task);
  recordLoopTicket(repo, "merged", lineHash);

  if (!isPartialLorePr(prBody)) {
    await settleIssue(deps, repo, issueNumber);
  }
  await deps.emitTick(repo);

  return `settled task ${task.id} as merged`;
}

async function recordTaskMerged(
  deps: MergeSuccessDeps,
  repo: string,
  task: LoopTask,
): Promise<void> {
  await deps.tasks.recordEvent(task.id, task.status, "merged", {
    settled_by: "pr-merged",
  });
}

const HAS_LORE_TASK = /^Lore-Task:/im;

/** Returns true when the PR body is a Lore-authored PR whose footer uses `Refs #N` (partial coverage) rather than `Closes #N`. */
function isPartialLorePr(prBody?: string | null): boolean {
  if (!prBody) {
    return false;
  }

  if (!HAS_LORE_TASK.test(prBody)) {
    return false;
  }

  return linkedIssueNumber(prBody) === null;
}

async function settleIssue(
  deps: MergeSuccessDeps,
  repo: string,
  issueNumber: number,
): Promise<void> {
  await deps.removeLabel(repo, issueNumber, LORE_BLOCKED_LABEL);
  await deps.comment(
    repo,
    issueNumber,
    "Lore's implementation loop sees this ticket's pull request merged and is marking it done, whatever the run itself reported.",
  );
  await deps.closeIssue(repo, issueNumber);
}
