import type {
  PullReview,
  ReviewComment,
  ReviewThread,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";

/** An open review thread a trusted person spoke last in, with where it sits and what was said. */
export interface PeopleThread {
  threadId: string;
  commentId: number;
  lastCommentId: number;
  path: string;
  line: ReviewComment["line"];
  comments: { author: string; body: string }[];
  lastCommentAt: string;
}

/** The review threads waiting on the loop: a trusted person spoke last. */
export function pendingPeopleThreads(
  threads: readonly ReviewThread[],
  comments: readonly ReviewComment[],
  trustedLogins: ReadonlySet<string>,
): PeopleThread[] {
  return threads
    .filter((thread) => !thread.isResolved && !thread.isOutdated)
    .filter((thread) => isTrustedLast(thread.comments, trustedLogins))
    .map((thread) => toPeopleThread(thread, comments))
    .filter((thread) => thread !== undefined);
}

function toPeopleThread(
  thread: ReviewThread,
  comments: readonly ReviewComment[],
): PeopleThread | undefined {
  const joined = thread.comments.map((threadComment) =>
    comments.find((comment) => comment.id === threadComment.databaseId),
  );
  const [first, last] = [joined[0], joined.at(-1)];

  return first && last
    ? {
        threadId: thread.id,
        commentId: first.id,
        lastCommentId: last.id,
        path: first.path,
        line: first.line,
        comments: joined.filter(isFound).map(authorAndBody),
        lastCommentAt: last.created_at,
      }
    : undefined;
}

function authorAndBody({ user, body }: ReviewComment): {
  author: string;
  body: string;
} {
  return { author: user, body };
}

function isFound(comment: ReviewComment | undefined): comment is ReviewComment {
  return comment !== undefined;
}

function isTrustedLast(
  threadComments: ReviewThread["comments"],
  trustedLogins: ReadonlySet<string>,
): boolean {
  const lastAuthor = threadComments.at(-1)?.author;

  return lastAuthor != null && trustedLogins.has(lastAuthor);
}

/** A request for changes a trusted person submitted in a review body. */
export interface PeopleReview {
  reviewId: number;
  author: string;
  body: string;
  submittedAt: string;
}

/** What settles a request for changes: the fix that read it (`readIds`, the reviews an earlier brief of this run carried), or, where no run is followed, the head commit pushed after it (`headCommittedAt`, the same instant counting as after). */
export type ReviewSettled =
  { readIds: ReadonlySet<number> } | { headCommittedAt: string };

/** The reviews waiting on the loop: a trusted person asked for changes, with a body, and no fix has read it yet. A push of its own (Lore's fix of other findings, a sync, a format commit) settles nothing: only a fix whose brief carried the review does. */
export function pendingPeopleReviews(
  reviews: readonly PullReview[],
  trustedLogins: ReadonlySet<string>,
  settled: ReviewSettled,
): PeopleReview[] {
  return reviews
    .filter((review) => review.state === "CHANGES_REQUESTED")
    .filter((review) => review.body.trim() !== "")
    .filter((review) => trustedLogins.has(review.user))
    .filter((review) => !isSettled(review, settled))
    .map((review) => ({
      reviewId: review.id,
      author: review.user,
      body: review.body,
      submittedAt: review.submitted_at,
    }));
}

function isSettled(review: PullReview, settled: ReviewSettled): boolean {
  return "readIds" in settled
    ? settled.readIds.has(review.id)
    : new Date(review.submitted_at) < new Date(settled.headCommittedAt);
}
