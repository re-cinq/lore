// The poster a post-review visit writes through: Lore's App or the lore-reviewer App, with the FR5.1 plain comment routed into the PR's single Lore-owned summary comment.

import type { Brief } from "@re-cinq/floor-station";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import {
  publishReviewProgress,
  type ReviewProgress,
} from "@re-cinq/lore-shared/review/review-progress.js";
import type { ReviewPoster } from "./post-review.js";
import type { PostReviewDeps, ReviewProject } from "./station.js";

export async function posterOf(
  deps: PostReviewDeps,
  brief: Brief,
  { project, pull, repo, headSha }: PosterSource,
): Promise<ReviewPoster> {
  const base = posterFor(
    project.pulls,
    await deps.reviewerFor(repo, pull?.author),
  );

  return summaryPoster(
    base,
    { project, appLogin: await deps.appLogin?.() },
    { brief, headSha },
  );
}

interface PosterSource {
  project: ReviewProject;
  pull: Pick<PullRef, "author"> | null;
  repo: string;
  headSha: string;
}

const FALLBACK_STAGE = 5;

interface SummaryTarget {
  brief: Brief;
  headSha: string;
}

/** The FR5.1 plain comment becomes the "fallback" section of the PR's single Lore-owned summary comment, when that comment can be written. */
function summaryPoster(
  poster: ReviewPoster,
  { project, appLogin }: { project: ReviewProject; appLogin?: string },
  target: SummaryTarget,
): ReviewPoster {
  const { issues } = project;

  if (!issues || !appLogin) {
    return poster;
  }
  const to = { pulls: project.pulls, issues };

  return replacedPoster(poster, {
    comment: (prNumber, body) =>
      publishReviewProgress(
        to,
        fallbackProgress(target, { appLogin, prNumber, body }),
      ),
  });
}

function fallbackProgress(
  { brief, headSha }: SummaryTarget,
  rest: { appLogin: string; prNumber: number; body: string },
): ReviewProgress {
  return {
    ...rest,
    runId: brief.runId,
    startedAt: Date.now(),
    stage: FALLBACK_STAGE,
    headSha,
    section: "fallback",
  };
}

function posterFor(
  pulls: ReviewPoster,
  createReview: ReviewPoster["createReview"] | undefined,
): ReviewPoster {
  return createReview ? replacedPoster(pulls, { createReview }) : pulls;
}

/** A poster forwarding to `base` with some methods replaced; written out because `base` is often a class instance, whose methods a spread drops. */
function replacedPoster(
  base: ReviewPoster,
  replaced: Partial<Pick<ReviewPoster, "createReview" | "comment">>,
): ReviewPoster {
  return {
    createReview:
      replaced.createReview ??
      ((number, input) => base.createReview(number, input)),
    comment: replaced.comment ?? ((number, body) => base.comment(number, body)),
    getDiff: (number) => base.getDiff(number),
    listReviews: base.listReviews?.bind(base),
    listIssueComments: base.listIssueComments?.bind(base),
  };
}
