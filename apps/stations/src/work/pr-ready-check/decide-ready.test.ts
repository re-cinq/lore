import { describe, expect, it } from "vitest";
import type { ReviewThread } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { awaitPrOutcome, decidePrReady } from "./decide-ready.js";

const thread = (over: Partial<ReviewThread> = {}): ReviewThread => ({
  id: "PRRT_1",
  isResolved: false,
  isOutdated: false,
  comments: [{ databaseId: 1 }],
  ...over,
});

describe("decidePrReady", () => {
  it("waits for pending CI on a branch GitHub calls behind, bringing it up to date only once it is otherwise ready", () => {
    expect(
      decidePrReady({
        ci: "pending",
        threads: [],
        openReviewRunCount: 0,
        hasCiHistory: true,
        mergeable: true,
        mergeState: "behind",
        review: "none",
      }),
    ).toEqual({ kind: "wait", reason: "ci_pending" });
  });

  it("sends a branch that conflicts with main to the sync as changes_requested, even with no checks on it", () => {
    expect(
      decidePrReady({
        ci: "none",
        threads: [],
        openReviewRunCount: 0,
        hasCiHistory: true,
        mergeable: false,
        mergeState: "dirty",
        review: "none",
      }),
    ).toEqual({
      kind: "blocked",
      reason: "pr_conflicting",
      outcome: "changes_requested",
    });
  });

  it("waits for the merge on green CI when GitHub has not computed mergeability yet", () => {
    expect(
      decidePrReady({
        ci: "success",
        threads: [],
        openReviewRunCount: 0,
        hasCiHistory: true,
        mergeable: null,
        mergeState: "unknown",
        review: "none",
      }),
    ).toEqual({ kind: "wait", reason: "ready_awaiting_merge" });
  });

  it("waits while CI is pending, whatever the threads say", () => {
    expect(
      decidePrReady({
        ci: "pending",
        threads: [thread()],
        openReviewRunCount: 0,
        hasCiHistory: true,
        mergeable: true,
        mergeState: "clean",
        review: "none",
      }),
    ).toEqual({ kind: "wait", reason: "ci_pending" });
  });

  it("blocks immediately on red CI without waiting for the review round-trip", () => {
    expect(
      decidePrReady({
        ci: "failure",
        threads: [],
        openReviewRunCount: 3,
        hasCiHistory: true,
        mergeable: true,
        mergeState: "clean",
        review: "none",
      }),
    ).toEqual({
      kind: "blocked",
      reason: "ci_red",
      outcome: "changes_requested",
    });
  });

  it("waits with ci_red_draft on red CI while the pull request is a draft", () => {
    expect(
      decidePrReady({
        ci: "failure",
        draft: true,
        threads: [],
        openReviewRunCount: 0,
        hasCiHistory: true,
        mergeable: true,
        mergeState: "clean",
        review: "none",
      }),
    ).toEqual({ kind: "wait", reason: "ci_red_draft" });
  });

  it("waits for the merge on green CI when every thread is resolved or outdated", () => {
    expect(
      decidePrReady({
        ci: "success",
        threads: [thread({ isResolved: true }), thread({ isOutdated: true })],
        openReviewRunCount: 0,
        hasCiHistory: true,
        mergeable: true,
        mergeState: "clean",
        review: "none",
      }),
    ).toEqual({ kind: "wait", reason: "ready_awaiting_merge" });
  });

  it("treats a repo with no checks configured as green and waits for the merge", () => {
    expect(
      decidePrReady({
        ci: "none",
        threads: [],
        openReviewRunCount: 0,
        hasCiHistory: false,
        mergeable: true,
        mergeState: "clean",
        review: "none",
      }),
    ).toEqual({ kind: "wait", reason: "ready_awaiting_merge" });
  });

  it("waits when a repo that runs CI reports no checks yet", () => {
    expect(
      decidePrReady({
        ci: "none",
        threads: [],
        openReviewRunCount: 0,
        hasCiHistory: true,
        mergeable: true,
        mergeState: "clean",
        review: "none",
      }),
    ).toEqual({ kind: "wait", reason: "ci_not_started" });
  });

  it("waits on unresolved threads while a review-family run is still open", () => {
    expect(
      decidePrReady({
        ci: "success",
        threads: [thread()],
        openReviewRunCount: 1,
        hasCiHistory: true,
        mergeable: true,
        mergeState: "clean",
        review: "none",
      }),
    ).toEqual({ kind: "wait", reason: "address_in_flight" });
  });
});

describe("decidePrReady on Lore's own review verdict", () => {
  it("sends Lore's changes_requested verdict on the head to the fix as changes_requested, with its threads still open", () => {
    expect(
      decidePrReady({
        ci: "success",
        threads: [thread()],
        openReviewRunCount: 0,
        hasCiHistory: true,
        mergeable: true,
        mergeState: "clean",
        review: "changes_requested",
      }),
    ).toEqual({
      kind: "blocked",
      reason: "review_changes_requested",
      outcome: "changes_requested",
    });
  });

  it("waits on Lore's changes_requested verdict while a re-check of a newer push is still open", () => {
    expect(
      decidePrReady({
        ci: "success",
        threads: [],
        openReviewRunCount: 1,
        hasCiHistory: true,
        mergeable: true,
        mergeState: "clean",
        review: "changes_requested",
      }),
    ).toEqual({ kind: "wait", reason: "address_in_flight" });
  });

  it("waits with ready_awaiting_merge for a green, reviewed PR with no open threads", () => {
    expect(
      decidePrReady({
        ci: "success",
        threads: [],
        openReviewRunCount: 0,
        hasCiHistory: true,
        mergeable: true,
        mergeState: "clean",
        review: "approved",
      }),
    ).toEqual({ kind: "wait", reason: "ready_awaiting_merge" });
  });
});

describe("the two blocked reasons resume differently", () => {
  it("red CI resumes changes_requested, which the line routes to fix-ci", () => {
    expect(
      decidePrReady({
        ci: "failure",
        threads: [],
        openReviewRunCount: 0,
        hasCiHistory: true,
        mergeable: true,
        mergeState: "clean",
        review: "none",
      }),
    ).toMatchObject({ outcome: "changes_requested" });
  });
});

describe("decidePrReady with no checks configured", () => {
  it("waits for the merge on an unresolved thread when ci is none, judging the threads like on green CI", () => {
    expect(
      decidePrReady({
        ci: "none",
        threads: [thread()],
        openReviewRunCount: 0,
        hasCiHistory: false,
        mergeable: true,
        mergeState: "clean",
        review: "none",
      }),
    ).toEqual({ kind: "wait", reason: "ready_awaiting_merge" });
  });
});

describe("decidePrReady on a branch behind main that no rule needs up to date", () => {
  it("waits for the merge on green CI when GitHub calls the pull request clean, however far main has moved (lore #2876 was rebased 6 times in one run)", () => {
    expect(
      decidePrReady({
        ci: "success",
        threads: [],
        openReviewRunCount: 0,
        hasCiHistory: true,
        mergeable: true,
        mergeState: "clean",
        review: "none",
      }),
    ).toEqual({ kind: "wait", reason: "ready_awaiting_merge" });
  });

  it("sends red CI on such a branch straight to the fix as ci_red, not to a rebase", () => {
    expect(
      decidePrReady({
        ci: "failure",
        threads: [],
        openReviewRunCount: 0,
        hasCiHistory: true,
        mergeable: true,
        mergeState: "unstable",
        review: "none",
      }),
    ).toEqual({
      kind: "blocked",
      reason: "ci_red",
      outcome: "changes_requested",
    });
  });

  it("sends a green, reviewed pull request 3 commits behind main to the sync as pr_behind", () => {
    expect(
      decidePrReady({
        ci: "success",
        hasCiHistory: true,
        threads: [],
        peopleThreads: [],
        now: "2026-12-01T12:00:00Z",
        openReviewRunCount: 0,
        mergeable: true,
        mergeState: "clean",
        review: "approved",
        behindBy: 3,
      }),
    ).toEqual({
      kind: "blocked",
      reason: "pr_behind",
      outcome: "changes_requested",
    });
  });
});

describe("decidePrReady on a person's review threads", () => {
  it("sends a person's thread last commented 6 minutes ago to the fix as review_changes_requested_by_people", () => {
    expect(
      decidePrReady({
        ci: "success",
        threads: [],
        openReviewRunCount: 0,
        hasCiHistory: true,
        mergeable: true,
        mergeState: "clean",
        review: "approved",
        now: "2026-12-01T12:00:00Z",
        peopleThreads: [{ lastCommentAt: "2026-12-01T11:54:00Z" }],
      }),
    ).toEqual({
      kind: "blocked",
      reason: "review_changes_requested_by_people",
      outcome: "changes_requested",
    });
  });

  it("waits with review_settling while a person's thread was last commented 4 minutes ago", () => {
    expect(
      decidePrReady({
        ci: "success",
        threads: [],
        openReviewRunCount: 0,
        hasCiHistory: true,
        mergeable: true,
        mergeState: "clean",
        review: "approved",
        now: "2026-12-01T12:00:00Z",
        peopleThreads: [{ lastCommentAt: "2026-12-01T11:56:00Z" }],
      }),
    ).toEqual({ kind: "wait", reason: "review_settling" });
  });

  it("keeps waiting for the merge on an unresolved thread the loop already answered, instead of ending the run", () => {
    expect(
      decidePrReady({
        ci: "success",
        threads: [thread()],
        openReviewRunCount: 0,
        hasCiHistory: true,
        mergeable: true,
        mergeState: "clean",
        review: "approved",
        now: "2026-12-01T12:00:00Z",
        peopleThreads: [],
      }),
    ).toEqual({ kind: "wait", reason: "ready_awaiting_merge" });
  });
});

describe("awaitPrOutcome", () => {
  it("routes each blocked reason of await-pr to its own fix outcome", () => {
    const reasons = [
      "pr_conflicting",
      "pr_behind",
      "ci_red",
      "review_changes_requested",
      "review_changes_requested_by_people",
    ] as const;

    expect(
      Object.fromEntries(
        reasons.map((reason) => [reason, awaitPrOutcome(reason)]),
      ),
    ).toEqual({
      pr_conflicting: "conflicting",
      pr_behind: "behind",
      ci_red: "ci_red",
      review_changes_requested: "review",
      review_changes_requested_by_people: "review",
    });
  });

  it("parks instead of sending Lore's review back to fix-review when fix-review already answered it on this head", () => {
    const input = {
      ci: "success" as const,
      threads: [],
      openReviewRunCount: 0,
      hasCiHistory: true,
      mergeable: true,
      mergeState: "clean",
      review: "changes_requested" as const,
    };

    expect(decidePrReady({ ...input, fixReviewDeclined: true })).toEqual({
      kind: "parked",
      reason: "review_declined",
      outcome: "failed",
    });
    expect(decidePrReady(input)).toEqual({
      kind: "blocked",
      reason: "review_changes_requested",
      outcome: "changes_requested",
    });
  });

  it("falls through to people's threads when fix-review already declined Lore's review on this head", () => {
    const input = {
      ci: "success" as const,
      threads: [],
      openReviewRunCount: 0,
      hasCiHistory: true,
      mergeable: true,
      mergeState: "clean",
      review: "changes_requested" as const,
      fixReviewDeclined: true,
      now: "2026-12-01T12:00:00Z",
    };

    expect(
      decidePrReady({
        ...input,
        peopleThreads: [{ lastCommentAt: "2026-12-01T11:54:00Z" }],
      }),
    ).toEqual({
      kind: "blocked",
      reason: "review_changes_requested_by_people",
      outcome: "changes_requested",
    });
    expect(
      decidePrReady({
        ...input,
        peopleThreads: [{ lastCommentAt: "2026-12-01T11:56:00Z" }],
      }),
    ).toEqual({ kind: "wait", reason: "review_settling" });
  });
});
