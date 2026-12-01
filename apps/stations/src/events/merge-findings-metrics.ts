// The findings a merged pull request leaves open: Lore review gaps marked blocking that nobody resolved before the merge.
import type { ReviewStartDeps } from "@re-cinq/lore-shared/review/floor-review-start.js";
import { recordOpenBlockingFindings } from "@re-cinq/lore-shared/otel/metrics.js";
import { openLoreFindings } from "@re-cinq/lore-shared/review/lore-review.js";

export interface ClosedPullRequest {
  repo: string;
  pr_number: number;
  merged?: unknown;
}

const BLOCKING = /\(blocking\)/i;

/** Records a merged pull request's open blocking findings; a close that is not a merge records nothing. */
export async function recordOpenBlockingFindingsAtMerge(
  review: ReviewStartDeps,
  closed: ClosedPullRequest,
): Promise<void> {
  if (closed.merged !== true) {
    return;
  }

  recordOpenBlockingFindings(
    closed.repo,
    await countBlocking(review, closed.pr_number),
  );
}

async function countBlocking(
  review: ReviewStartDeps,
  prNumber: number,
): Promise<number> {
  const [reviews, comments, threads] = await Promise.all([
    review.pulls.listReviews(prNumber),
    review.pulls.listComments(prNumber),
    review.pulls.listReviewThreads(prNumber),
  ]);

  return openLoreFindings(reviews, comments, threads).filter(({ body }) =>
    BLOCKING.test(body),
  ).length;
}
