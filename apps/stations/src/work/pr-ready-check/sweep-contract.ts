import type {
  CheckRun,
  JobFailure,
  PullCommit,
  ReviewThread,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import type { PeopleReview, PeopleThread } from "./people-threads.js";
import type { RunGraph } from "@re-cinq/lore-shared/project/assembly-runs/run-graph.js";
import type {
  ParkedNode,
  ParkedTarget,
} from "@re-cinq/lore-shared/project/assembly-runs/parked-node.js";

/** The line whose runs also park on the PR's settled state (`await-pr`). */
export const LOOP_BLUEPRINT = "implementation-loop";

/** Every line that parks on its PR's CI (`await-ci`) after pushing: the loop, and the lines whose in-pod `validate` deferred to CI (2026-09-29). */
export const CI_WAIT_BLUEPRINTS = [
  LOOP_BLUEPRINT,
  "gap-fill",
  "onboard",
] as const;

/** The slice of one open run the sweep reads. */
export interface LoopRunSlice {
  id: string;
  blueprintName: string;
  repo: string;
  status: string;
  args: Record<string, unknown>;
  graph: RunGraph | null;
}

/** What the sweep will tell a parked node, or null while there is nothing worth waking it for. Both parks report through this one shape, so the tally and the reporter need not know which kind resolved. */
export interface ParkedReport {
  outcome: "success" | "changes_requested" | "failed";
  args: Record<string, unknown>;
}

export interface PrReadyCheckDeps {
  listOpenLoopRuns(): Promise<LoopRunSlice[]>;
  listStationRuns(runId: string): Promise<ParkedNode[]>;
  /** The PR's commits, oldest first as GitHub lists them — the judged sha is derived from them, not from the head (FR15). */
  listPrCommits(repo: string, number: number): Promise<PullCommit[]>;
  /** Every check run for a ref. Read raw, because a red verdict has to NAME what failed. */
  listChecks(repo: string, ref: string): Promise<CheckRun[]>;
  /** How a failed Actions job failed, from the job itself: its check run reports nothing. Null when GitHub will not say. */
  failedJob(repo: string, jobId: number): Promise<JobFailure | null>;
  /** GitHub's mergeability for the PR: false when it conflicts (and so gets no workflow run at all), null while GitHub computes it. */
  prMergeable(repo: string, number: number): Promise<boolean | null>;
  /** GitHub's `mergeable_state` for the PR. It is `behind` only when a branch rule asks the PR to be up to date with its base, which is the one case a branch behind main must be rebased before it can merge. */
  prMergeState(repo: string, number: number): Promise<string>;
  /** Commits the default branch has that the pull request's head branch lacks; undefined when GitHub cannot compare. */
  prBehindBy?(repo: string, number: number): Promise<number | undefined>;
  /** Whether the pull request is a draft; red CI is acted on only once it is ready for review. */
  prDraft?(repo: string, number: number): Promise<boolean | undefined>;
  /** The pull request's unresolved, current review threads whose last comment is by a trusted person, each with that comment's time. */
  prPeopleThreads?(
    repo: string,
    number: number,
  ): Promise<readonly PeopleThread[]>;
  /** The pull request's requests for changes in a review body, by a trusted person, that no fix has read: `readIds` are the reviews the run's earlier briefs carried. Without them (no run is followed) a review counts while it is newer than the head commit. */
  prPeopleReviews?(
    repo: string,
    number: number,
    readIds?: readonly number[],
  ): Promise<readonly PeopleReview[]>;
  /** The ISO time of the judgement. */
  now?(): string;
  /** Does this repo run checks at all? A repo fact, not a clock. */
  hasCiHistory(repo: string): Promise<boolean>;
  listReviewThreads(repo: string, number: number): Promise<ReviewThread[]>;
  /** The files `head` changed since `base`, or null when GitHub cannot compare them: what tells a finding's file was touched after it. */
  filesChangedSince(
    repo: string,
    base: string,
    head: string,
  ): Promise<string[] | null>;
  replyToReviewComment(
    repo: string,
    number: number,
    commentId: number,
    body: string,
  ): Promise<void>;
  resolveReviewThread(repo: string, threadId: string): Promise<void>;
  /** Open runs of PR-review family for this PR — "address round-trip in flight" signal. */
  countOpenReviewRuns(repo: string, number: number): Promise<number>;
  /** What Lore's newest review of the PR said, its body and inline comments as one text: what the fix is handed when that review asked for changes. */
  loreReviewFeedback(repo: string, number: number): Promise<string>;
  report(
    target: ParkedTarget,
    outcome: "success" | "changes_requested" | "failed",
    args?: Record<string, unknown>,
  ): Promise<void>;
}
