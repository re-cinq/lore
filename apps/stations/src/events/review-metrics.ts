// The review counters a submitted review moves: Gate 2 rejections on loop pull requests, and a person's rejection of a head the Lore review passed.
import {
  isBotActor,
  isChangesRequestedReview,
} from "@re-cinq/lore-shared/review/code-review-decisions.js";
import type { ReviewStartDeps } from "@re-cinq/lore-shared/review/floor-review-start.js";
import { loreReviewVerdict } from "@re-cinq/lore-shared/project/pulls/check-runs.js";
import {
  recordReviewChangesRequested,
  recordReviewRejectedAfterPass,
} from "@re-cinq/lore-shared/otel/metrics.js";
import { issueNumberFromLoopBranch } from "@re-cinq/lore-shared/backlog/loop-merge-success.js";

// eslint-disable-next-line re-lint/no-row-types-outside-models
export interface SubmittedReview {
  repo: string;
  pr_number: number;
  branch?: string;
  review_id?: number | null;
  review_state?: string;
  review_commit_id?: string;
  review_author?: string;
}

export type ReviewReader = (repo: string) => Promise<ReviewStartDeps>;

const METRIC_TIMEOUT_MS = 10_000;
const COUNTED_REVIEWS_MAX = 5_000;

/** Reviews already counted, by metric and review id: the bus redelivers a review whose handler failed later, and a counter of reviews must not count the attempts. Bounded, oldest forgotten first. */
const countedReviews = new Set<string>();

/** Counts the review on both counters; the pass check reads GitHub in the background, so a slow read never delays the reply to the review. */
export function recordReviewMetrics(
  review: ReviewReader,
  submitted: SubmittedReview,
): void {
  recordLoopChangesRequested(submitted);
  void recordRejectedAfterPass(review, submitted);
}

function recordLoopChangesRequested(submitted: SubmittedReview): void {
  if (
    isChangesRequestedReview(submitted.review_state) &&
    issueNumberFromLoopBranch(submitted.branch ?? "") !== null &&
    firstCount("changes_requested", submitted)
  ) {
    recordReviewChangesRequested(submitted.repo);
  }
}

/** A person's request for changes on a head the `lore/code-review` check passed: the agent review let through what a human then rejected. */
async function recordRejectedAfterPass(
  review: ReviewReader,
  submitted: SubmittedReview,
): Promise<void> {
  if (!isHumanChangesRequested(submitted)) {
    return;
  }

  try {
    const passed = await withTimeout(
      headPassedLoreReview(review, submitted),
      METRIC_TIMEOUT_MS,
    );

    if (passed && firstCount("rejected_after_pass", submitted)) {
      recordReviewRejectedAfterPass(submitted.repo);
    }
  } catch {
    // A metric must never stop the review handler from doing its work.
  }
}

/** True the first time a review is seen for a metric; a review without an id cannot be recognised and always counts. */
function firstCount(metric: string, submitted: SubmittedReview): boolean {
  if (submitted.review_id == null) {
    return true;
  }

  const key = `${metric}:${submitted.repo}#${submitted.pr_number}:${submitted.review_id}`;

  if (countedReviews.has(key)) {
    return false;
  }
  countedReviews.add(key);
  forgetOldestBeyondMax();

  return true;
}

function forgetOldestBeyondMax(): void {
  if (countedReviews.size <= COUNTED_REVIEWS_MAX) {
    return;
  }

  const [oldest] = countedReviews;

  countedReviews.delete(oldest);
}

function isHumanChangesRequested(submitted: SubmittedReview): boolean {
  return (
    isChangesRequestedReview(submitted.review_state) &&
    !isBotActor(submitted.review_author ?? "")
  );
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;

  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("metric timed out")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function headPassedLoreReview(
  review: ReviewReader,
  submitted: SubmittedReview,
): Promise<boolean> {
  const { pulls } = await review(submitted.repo);
  const headSha =
    submitted.review_commit_id ??
    (await pulls.get(submitted.pr_number))?.headSha;

  if (!headSha) {
    return false;
  }

  return loreReviewVerdict(await pulls.listChecks(headSha)) === "approved";
}
