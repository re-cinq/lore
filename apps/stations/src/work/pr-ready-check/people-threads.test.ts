import type {
  PullReview,
  ReviewComment,
  ReviewThread,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { describe, expect, it } from "vitest";
import {
  pendingPeopleReviews,
  pendingPeopleThreads,
} from "./people-threads.js";

function reviewComment(
  id: number,
  user: string,
  created_at: string,
): ReviewComment {
  return {
    id,
    path: "src/a.ts",
    line: 3,
    body: "please look",
    user,
    created_at,
  };
}

describe("pendingPeopleThreads", () => {
  it("returns the thread's ids, place, comments and last comment time for an open, current thread a trusted person commented last", () => {
    const threads: ReviewThread[] = [
      {
        id: "T1",
        isResolved: false,
        isOutdated: false,
        comments: [
          { databaseId: 1, author: "lore-agent[bot]" },
          { databaseId: 2, author: "alice" },
        ],
      },
    ];
    const comments = [
      reviewComment(1, "lore-agent[bot]", "2026-12-01T11:40:00Z"),
      reviewComment(2, "alice", "2026-12-01T11:50:00Z"),
    ];

    expect(pendingPeopleThreads(threads, comments, new Set(["alice"]))).toEqual(
      [
        {
          threadId: "T1",
          commentId: 1,
          path: "src/a.ts",
          line: 3,
          comments: [
            { author: "lore-agent[bot]", body: "please look" },
            { author: "alice", body: "please look" },
          ],
          lastCommentId: 2,
          lastCommentAt: "2026-12-01T11:50:00Z",
        },
      ],
    );
  });

  it("leaves out resolved, outdated, and threads last commented by someone untrusted", () => {
    const threads: ReviewThread[] = [
      {
        id: "T1",
        isResolved: true,
        isOutdated: false,
        comments: [{ databaseId: 1, author: "alice" }],
      },
      {
        id: "T2",
        isResolved: false,
        isOutdated: true,
        comments: [{ databaseId: 2, author: "alice" }],
      },
      {
        id: "T3",
        isResolved: false,
        isOutdated: false,
        comments: [{ databaseId: 3, author: "mallory" }],
      },
    ];
    const comments = [
      reviewComment(1, "alice", "2026-12-01T11:00:00Z"),
      reviewComment(2, "alice", "2026-12-01T11:10:00Z"),
      reviewComment(3, "mallory", "2026-12-01T11:20:00Z"),
    ];

    expect(pendingPeopleThreads(threads, comments, new Set(["alice"]))).toEqual(
      [],
    );
  });
});

describe("pendingPeopleReviews", () => {
  const headCommittedAt = "2026-12-01T11:00:00Z";
  const trusted = new Set(["alice"]);
  const changesRequested: PullReview = {
    id: 900,
    state: "CHANGES_REQUESTED",
    body: "Please split this function.",
    user: "alice",
    submitted_at: "2026-12-01T11:50:00Z",
  };
  const unread = { readIds: new Set<number>() };

  it("returns alice's request for changes with a body that no fix has read", () => {
    expect(pendingPeopleReviews([changesRequested], trusted, unread)).toEqual([
      {
        reviewId: 900,
        author: "alice",
        body: "Please split this function.",
        submittedAt: "2026-12-01T11:50:00Z",
      },
    ]);
  });

  it("leaves out one with an empty body, an approval and mallory's", () => {
    const reviews: PullReview[] = [
      { ...changesRequested, id: 902, body: "" },
      { ...changesRequested, id: 903, state: "APPROVED" },
      { ...changesRequested, id: 904, user: "mallory" },
    ];

    expect(pendingPeopleReviews(reviews, trusted, unread)).toEqual([]);
  });

  it("keeps a review older than the head commit until a fix has read it, and drops it once its id is among those read", () => {
    const older = { ...changesRequested, submitted_at: "2026-12-01T10:30:00Z" };

    expect(pendingPeopleReviews([older], trusted, unread)).toHaveLength(1);
    expect(
      pendingPeopleReviews([older], trusted, { readIds: new Set([900]) }),
    ).toEqual([]);
  });

  it("without a run to follow, counts a review newer than the head commit or made at the same instant, and not an older one", () => {
    const at = (id: number, submitted_at: string): PullReview => ({
      ...changesRequested,
      id,
      submitted_at,
    });
    const reviews = [
      at(1, "2026-12-01T11:00:01Z"),
      at(2, headCommittedAt),
      at(3, "2026-12-01T10:59:59Z"),
    ];

    expect(
      pendingPeopleReviews(reviews, trusted, { headCommittedAt }).map(
        ({ reviewId }) => reviewId,
      ),
    ).toEqual([1, 2]);
  });
});
