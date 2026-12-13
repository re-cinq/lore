// A pull request's lifecycle, as the bus delivers it, turned into starts and cancels on the external floor. The retry and dead-lettering are the bus's, so a floor out of reach costs a delayed review and not a lost one.
import type { EventHandler } from "@re-cinq/lore-shared/project/events/drain-loop.js";
import { autoReviewEnabled } from "@re-cinq/lore-shared/loops/auto-review-enabled.js";
import { reviewBelowWriteOn } from "@re-cinq/lore-shared/loops/review-below-write.js";
import { PlatformGitHub } from "@re-cinq/lore-shared/project/lib/platform-github.js";
import {
  isBotActor,
  isChangesRequestedReview,
  isReviewRequest,
} from "@re-cinq/lore-shared/review/code-review-decisions.js";
import {
  closeReviewsForPr,
  reviewOrRecheck,
  startRecheck,
  startReply,
  startReview,
  type ReviewStartDeps,
} from "@re-cinq/lore-shared/review/floor-review-start.js";
import { hasReviewedPr } from "@re-cinq/lore-shared/review/floor-review-runs.js";
import { authorHasWrite } from "@re-cinq/lore-shared/review/author-has-write.js";
import { reviewerIsTrusted } from "@re-cinq/lore-shared/review/reviewer-is-trusted.js";
import { loreAppLogin } from "@re-cinq/lore-shared/project/github-installations/lore-app-login.js";
import { reviewStartDeps } from "@re-cinq/lore-shared/review/review-start-deps.js";
import { projectFor } from "../outbound/project-boot.js";
import { githubInstallations, settings } from "../outbound/queues.js";
import { installationActive } from "./installation-paused.js";
import { recordReviewMetrics } from "./review-metrics.js";
import {
  recordOpenBlockingFindingsAtMerge,
  type ClosedPullRequest,
} from "./merge-findings-metrics.js";
import { issueNumberFromLoopBranch } from "@re-cinq/lore-shared/backlog/loop-merge-success.js";

export interface FloorReviewDeps {
  autoReview(repo: string): Promise<boolean>;
  review(repo: string): Promise<ReviewStartDeps>;
  /** FR-584: false while the repository's organization is suspended or uninstalled. */
  installationActive?(repo: string): Promise<boolean>;
  /** GitHub's collaborator permission of a login on the repository, which confirms a reviewer GitHub reports as CONTRIBUTOR or NONE; absent, such a reviewer is not trusted. */
  permissionOf?(repo: string, login: string): Promise<string>;
}

export const floorReviewProductionDeps: FloorReviewDeps = {
  autoReview: async (repo) =>
    autoReviewEnabled(await settings().rawSettings(repo)),
  installationActive,
  permissionOf: (repo, login) =>
    new PlatformGitHub(process.env).permissionOfLogin(repo, login),
  review: async (repo) => ({
    ...(await reviewStartDeps(await projectFor(repo))),
    authorMayBeReviewed: (pr) => authorMayBeReviewed(repo, pr.author),
  }),
};

/** FR-090: an author without `write` is reviewed only when the repository's `review_below_write` is true. */
async function authorMayBeReviewed(
  repo: string,
  author: string | undefined,
): Promise<boolean> {
  if (reviewBelowWriteOn(await settings().rawSettings(repo))) {
    return true;
  }

  return authorHasWrite(
    {
      appLogin: loreAppLogin,
      permissionOf: (name, login) =>
        new PlatformGitHub(
          process.env,
          githubInstallations(),
        ).permissionOfLogin(name, login),
    },
    repo,
    author,
  );
}

const PUSHED_OR_OPENED = [
  "github.pull_request.opened",
  "github.pull_request.synchronize",
  "github.pull_request.reopened",
  "github.pull_request.ready_for_review",
];
const COMMENTED = [
  "github.issue_comment.created",
  "github.pull_request_review_comment.created",
];

// The `pipeline.events` params the GitHub map writes (github-map.ts), GitHub-shaped.
interface PullRequestParams {
  repo: string;
  pr_number: number;
}
// eslint-disable-next-line re-lint/no-row-types-outside-models
interface CommentParams extends PullRequestParams {
  comment_author: string;
  comment_author_association?: string;
  comment_body: string;
}
// eslint-disable-next-line re-lint/no-row-types-outside-models
interface ReviewParams extends PullRequestParams {
  branch?: string;
  review_id?: number | null;
  review_state?: string;
  review_commit_id?: string;
  review_author?: string;
  review_author_association?: string;
}

const CI_FINISHED = "github.check_suite.completed";

export const FLOOR_REVIEW_EVENTS: readonly string[] = [
  ...PUSHED_OR_OPENED,
  ...COMMENTED,
  "github.pull_request.closed",
  "github.pull_request_review.submitted",
  CI_FINISHED,
];

export function floorReviewHandlers(
  deps: FloorReviewDeps,
): Map<string, EventHandler> {
  return new Map<string, EventHandler>([
    ...PUSHED_OR_OPENED.map(
      (name) => [name, whileActive(deps, onPush(deps))] as const,
    ),
    ...COMMENTED.map(
      (name) => [name, whileActive(deps, onComment(deps))] as const,
    ),
    ["github.pull_request.closed", onClose(deps)],
    [
      "github.pull_request_review.submitted",
      whileActive(deps, onReviewSubmitted(deps)),
    ],
    [CI_FINISHED, whileActive(deps, onCiFinished(deps))],
  ]);
}

/** FR-584: no run starts and no GitHub call for a suspended or uninstalled organization; a later event, once the installation is active, is handled as usual. */
function whileActive(
  deps: FloorReviewDeps,
  handler: EventHandler,
): EventHandler {
  return async (params) => {
    const repo = (params as { repo?: string }).repo;

    if (
      repo &&
      deps.installationActive &&
      !(await deps.installationActive(repo))
    ) {
      console.log(
        `[stations] floor-review: ${repo}: paused, installation suspended or uninstalled`,
      );

      return;
    }
    await handler(params);
  };
}

/** A check suite finished on a pull request's head: a re-check that waited for CI may start now. Only a pull request a review already ran on is re-checked; the first review starts from the pull request's own events. */
function onCiFinished(deps: FloorReviewDeps): EventHandler {
  return async (params) => {
    const { repo, pr_numbers: numbers } = params as {
      repo: string;
      pr_numbers?: number[];
    };

    if ((numbers ?? []).length === 0 || !(await deps.autoReview(repo))) {
      return;
    }
    const review = await deps.review(repo);

    for (const prNumber of numbers ?? []) {
      await recheckReviewed(review, { repo, prNumber, autoReview: true });
    }
  };
}

/** A check suite names no person, so the re-check it starts is started on behalf of the pull request's author; a pull request with no author leaves the starter unnamed. */
async function recheckReviewed(
  review: ReviewStartDeps,
  target: { repo: string; prNumber: number; autoReview: boolean },
): Promise<void> {
  if (!(await hasReviewedPr(review.floor, target))) {
    return;
  }
  const pull = await review.pulls.get(target.prNumber);

  await startRecheck(review, { ...target, senderGithubId: pull?.authorId });
}

function onPush(deps: FloorReviewDeps): EventHandler {
  return async (params) => {
    const { repo, pr_number: prNumber } =
      params as unknown as PullRequestParams;
    const autoReview = await deps.autoReview(repo);

    if (autoReview) {
      await reviewOrRecheck(await deps.review(repo), {
        repo,
        prNumber,
        autoReview,
        senderGithubId: senderGithubIdOf(params),
      });
    }
  };
}

/** Only the explicit `@lore review` drives a comment, and like the run page's button it is asked for by hand: it reviews a draft and passes the `auto_review` opt-in. It spends a review, so only someone who may write to the repository can ask; a bot's own comment is dropped before any call, which is the loop breaker. */
function onComment(deps: FloorReviewDeps): EventHandler {
  return async (params) => {
    const asked = params as unknown as CommentParams;

    if (!(await asksForReview(deps, asked))) {
      return;
    }

    await startReview(await deps.review(asked.repo), {
      ...targetOf(asked),
      senderGithubId: senderGithubIdOf(params),
      autoReview: true,
      forced: true,
    });
  };
}

async function asksForReview(
  deps: FloorReviewDeps,
  asked: CommentParams,
): Promise<boolean> {
  if (
    isBotActor(asked.comment_author) ||
    !isReviewRequest(asked.comment_body)
  ) {
    return false;
  }

  return reviewerIsTrusted(deps, asked.repo, {
    login: asked.comment_author,
    association: asked.comment_author_association ?? "",
  });
}

/** A request-changes review from someone who may write to the repository becomes a work order; an approval, a bot's review or a stranger's starts nothing. */
function onReviewSubmitted(deps: FloorReviewDeps): EventHandler {
  return async (params) => {
    const submitted = params as unknown as ReviewParams;

    recordReviewMetrics((repo) => deps.review(repo), submitted);
    const autoReview = await deps.autoReview(submitted.repo);

    if (!autoReview || !(await ordersWork(deps, submitted))) {
      return;
    }
    await startReply(await deps.review(submitted.repo), {
      ...targetOf(submitted),
      senderGithubId: senderGithubIdOf(params),
      autoReview,
      reviewId: submitted.review_id!,
      reviewAuthor: submitted.review_author ?? "",
    });
  };
}

async function ordersWork(
  deps: FloorReviewDeps,
  submitted: ReviewParams,
): Promise<boolean> {
  if (
    !submitted.review_id ||
    isLoopBranch(submitted.branch) ||
    !isChangesRequestedReview(submitted.review_state)
  ) {
    return false;
  }

  return reviewerIsTrusted(deps, submitted.repo, {
    login: submitted.review_author ?? "",
    association: submitted.review_author_association ?? "",
  });
}

function isLoopBranch(branch: string | undefined): boolean {
  return issueNumberFromLoopBranch(branch ?? "") !== null;
}

function onClose(deps: FloorReviewDeps): EventHandler {
  return async (params) => {
    const closed = params as unknown as ClosedPullRequest;
    const review = await deps.review(closed.repo);

    await closeReviewsForPr(review.floor, targetOf(closed));
    await whileActive(deps, () =>
      recordOpenBlockingFindingsAtMerge(review, closed),
    )(params);
  };
}

function targetOf(params: PullRequestParams) {
  return { repo: params.repo, prNumber: params.pr_number };
}

function senderGithubIdOf(params: Record<string, unknown>): number | undefined {
  return typeof params.sender_github_id === "number"
    ? params.sender_github_id
    : undefined;
}
