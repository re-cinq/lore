import { describe, expect, it } from "vitest";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import {
  recordedFloor,
  type FloorRequest,
} from "@re-cinq/lore-shared/floor/recorded-floor.js";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import {
  FLOOR_REVIEW_EVENTS,
  floorReviewHandlers,
} from "./floor-review-handlers.js";

const OPEN_PULL: PullRef = {
  repo: "re-cinq/lore",
  number: 412,
  title: "Fix the login",
  branch: "fix/login",
  state: "open",
  labels: [],
  url: "https://github.com/re-cinq/lore/pull/412",
  author: "gedaiu",
  draft: false,
  headSha: "sha-new",
};

const OPEN_REVIEW_RUN = {
  id: "open-1",
  lineId: "code-review",
  lineHash: "hash",
  repo: "github.com/re-cinq/lore",
  subjectKey: null,
  startItems: {
    pr_url: { kind: "value", ref: OPEN_PULL.url, by: "lore" },
    head_sha: { kind: "value", ref: "sha-old", by: "lore" },
  },
  outcome: null,
  reason: null,
  finishedAt: null,
};

function scene(
  given: {
    autoReview?: boolean;
    runs?: unknown[];
    pull?: PullRef;
    permissionOf?: (repo: string, login: string) => Promise<string>;
  } = {},
) {
  const recorded = recordedFloor((request) =>
    answerOf(request, given.runs ?? []),
  );
  const handlers = floorReviewHandlers({
    autoReview: () => Promise.resolve(given.autoReview ?? true),
    permissionOf: given.permissionOf ?? (() => Promise.resolve("none")),
    review: (repo) =>
      Promise.resolve({
        floor: recorded.floor,
        runs: new FloorRuns(repo, recorded.floor),
        pulls: {
          get: () => Promise.resolve(given.pull ?? OPEN_PULL),
          comment: () => Promise.resolve(),
          listCommits: () => Promise.resolve([]),
          listReviews: () => Promise.resolve([]),
          listComments: () => Promise.resolve([]),
          listReviewThreads: () => Promise.resolve([]),
          listChecks: () => Promise.resolve([]),
          netChange: () => Promise.resolve(null),
        },
        issues: { get: () => Promise.resolve(null) },
        checks: { upsertCheckRun: () => Promise.resolve() },
      }),
  });
  const deliver = (eventName: string, params: Record<string, unknown>) =>
    handlers.get(eventName)!({
      repo: "re-cinq/lore",
      pr_number: 412,
      ...params,
    });

  return { deliver, handlers, requests: recorded.requests };
}

function answerOf(request: FloorRequest, runs: unknown[]): unknown {
  if (request.path.startsWith("/assembly-runs?")) {
    const line = new URLSearchParams(request.path.split("?")[1]).get("line");

    return {
      items: runs.filter(
        (run) => !line || (run as { lineId?: string }).lineId === line,
      ),
      nextCursor: null,
    };
  }

  return { run: { id: "run-new" }, joined: true };
}

function writes(requests: FloorRequest[]): string[] {
  return requests
    .filter((request) => request.method === "POST")
    .map((request) => request.path);
}

function startedBy(requests: FloorRequest[]): unknown[] {
  return requests
    .filter((request) => request.path.endsWith("/start"))
    .map(
      (request) =>
        (request.body as { startItems: { started_by?: { ref: unknown } } })
          .startItems.started_by?.ref,
    );
}

describe("floorReviewHandlers", () => {
  it("answers every review event name it asks the bus for", () => {
    const { handlers } = scene();

    expect([...handlers.keys()].sort()).toEqual(
      [...FLOOR_REVIEW_EVENTS].sort(),
    );
  });

  it("starts code-review when a pull request opens in a repository with auto_review on", async () => {
    const { deliver, requests } = scene();

    await deliver("github.pull_request.opened", {});

    expect(writes(requests)).toEqual(["/assembly-lines/code-review/start"]);
  });

  it("asks the floor nothing when auto_review is off", async () => {
    const { deliver, requests } = scene({ autoReview: false });

    await deliver("github.pull_request.synchronize", {});

    expect(requests).toEqual([]);
  });

  it("starts a forced code-review when gedaiu comments @lore review", async () => {
    const { deliver, requests } = scene();

    await deliver("github.issue_comment.created", {
      comment_author: "gedaiu",
      comment_author_association: "MEMBER",
      comment_body: "@lore review",
    });

    expect(writes(requests)).toEqual(["/assembly-lines/code-review/start"]);
  });

  it("starts a forced code-review when gedaiu comments @lore review on a draft pull request", async () => {
    const { deliver, requests } = scene({
      pull: { ...OPEN_PULL, draft: true },
    });

    await deliver("github.issue_comment.created", {
      comment_author: "gedaiu",
      comment_author_association: "MEMBER",
      comment_body: "@lore review",
    });

    expect(writes(requests)).toEqual(["/assembly-lines/code-review/start"]);
  });

  it("starts nothing for a plain comment", async () => {
    const { deliver, requests } = scene();

    await deliver("github.issue_comment.created", {
      comment_author: "gedaiu",
      comment_author_association: "MEMBER",
      comment_body: "looks fine to me",
    });

    expect(requests).toEqual([]);
  });

  it("starts nothing when the lore bot comments @lore review", async () => {
    const { deliver, requests } = scene();

    await deliver("github.pull_request_review_comment.created", {
      comment_author: "lore[bot]",
      comment_body: "@lore review",
    });

    expect(requests).toEqual([]);
  });

  it("starts code-review-reply for a MEMBER's request-changes review 99", async () => {
    const { deliver, requests } = scene();

    await deliver("github.pull_request_review.submitted", {
      review_id: 99,
      review_state: "changes_requested",
      review_author: "gedaiu",
      review_author_association: "MEMBER",
    });

    expect(writes(requests)).toEqual([
      "/assembly-lines/code-review-reply/start",
    ]);
  });

  it("starts nothing for a request-changes review from a stranger with association NONE", async () => {
    const { deliver, requests } = scene();

    await deliver("github.pull_request_review.submitted", {
      review_id: 99,
      review_state: "changes_requested",
      review_author: "stranger",
      review_author_association: "NONE",
    });

    expect(requests).toEqual([]);
  });

  it("starts nothing for a request-changes review that names no author, or a bot, even with association MEMBER", async () => {
    const { deliver, requests } = scene();

    await deliver("github.pull_request_review.submitted", {
      review_id: 99,
      review_state: "changes_requested",
      review_author_association: "MEMBER",
    });
    await deliver("github.pull_request_review.submitted", {
      review_id: 100,
      review_state: "changes_requested",
      review_author: "other-app[bot]",
      review_author_association: "MEMBER",
    });

    expect(requests).toEqual([]);
  });

  it("starts nothing for an approving review", async () => {
    const { deliver, requests } = scene();

    await deliver("github.pull_request_review.submitted", {
      review_id: 99,
      review_state: "approved",
      review_author: "gedaiu",
      review_author_association: "OWNER",
    });

    expect(requests).toEqual([]);
  });

  it("leaves alice's request for changes on the loop's pull request for issue 12 to the loop, starting no reply run", async () => {
    const { deliver, requests } = scene();

    await deliver("github.pull_request_review.submitted", {
      review_id: 99,
      review_state: "changes_requested",
      review_author: "alice",
      review_author_association: "MEMBER",
      branch: "lore/implementation-loop/issue-12",
    });

    expect(writes(requests)).toEqual([]);
  });

  it("cancels the open review of a closed pull request even with auto_review off", async () => {
    const { deliver, requests } = scene({
      autoReview: false,
      runs: [OPEN_REVIEW_RUN],
    });

    await deliver("github.pull_request.closed", {});

    expect(writes(requests)).toEqual(["/assembly-runs/open-1/cancel"]);
  });

  it("starts a forced code-review when MEMBER gedaiu comments @lore review in a repository with auto_review off", async () => {
    const { deliver, requests } = scene({ autoReview: false });

    await deliver("github.issue_comment.created", {
      comment_author: "gedaiu",
      comment_author_association: "MEMBER",
      comment_body: "@lore review",
    });

    expect(writes(requests)).toEqual(["/assembly-lines/code-review/start"]);
  });

  it("starts nothing when a stranger with association NONE comments @lore review", async () => {
    const { deliver, requests } = scene();

    await deliver("github.issue_comment.created", {
      comment_author: "passer-by",
      comment_author_association: "NONE",
      comment_body: "@lore review",
    });

    expect(requests).toEqual([]);
  });
});

const PERMISSIONS: Record<string, string> = {
  "private-member": "write",
  reader: "read",
};

function permissionOf(_repo: string, login: string): Promise<string> {
  return Promise.resolve(PERMISSIONS[login] ?? "none");
}

function changesRequestedBy(login: string): Record<string, unknown> {
  return {
    review_id: 99,
    review_state: "changes_requested",
    review_author: login,
    review_author_association: "CONTRIBUTOR",
  };
}

function reviewAskedBy(login: string): Record<string, unknown> {
  return {
    comment_author: login,
    comment_author_association: "CONTRIBUTOR",
    comment_body: "@lore review",
  };
}

describe("floorReviewHandlers for a reviewer GitHub reports as CONTRIBUTOR", () => {
  it("starts code-review-reply for a request-changes review from private-member, whose permission on the repository is write", async () => {
    const { deliver, requests } = scene({ permissionOf });

    await deliver(
      "github.pull_request_review.submitted",
      changesRequestedBy("private-member"),
    );

    expect(writes(requests)).toEqual([
      "/assembly-lines/code-review-reply/start",
    ]);
  });

  it("starts nothing for a request-changes review from reader, whose permission is read, or when the permission lookup fails", async () => {
    const read = scene({ permissionOf });
    const failing = scene({
      permissionOf: () => Promise.reject(new Error("GitHub answered 502")),
    });

    await read.deliver(
      "github.pull_request_review.submitted",
      changesRequestedBy("reader"),
    );
    await failing.deliver(
      "github.pull_request_review.submitted",
      changesRequestedBy("private-member"),
    );

    expect([read.requests, failing.requests]).toEqual([[], []]);
  });

  it("starts a forced code-review when private-member comments @lore review, and nothing when reader does", async () => {
    const writer = scene({ permissionOf });
    const reader = scene({ permissionOf });

    await writer.deliver(
      "github.issue_comment.created",
      reviewAskedBy("private-member"),
    );
    await reader.deliver(
      "github.issue_comment.created",
      reviewAskedBy("reader"),
    );

    expect([writes(writer.requests), writes(reader.requests)]).toEqual([
      ["/assembly-lines/code-review/start"],
      [],
    ]);
  });

  it("asks GitHub for no permission when a CONTRIBUTOR's comment is not @lore review or their review approves", async () => {
    const asked: string[] = [];
    const { deliver } = scene({
      permissionOf: (_repo, login) => {
        asked.push(login);

        return Promise.resolve("write");
      },
    });

    await deliver("github.issue_comment.created", {
      ...reviewAskedBy("private-member"),
      comment_body: "looks fine to me",
    });
    await deliver("github.pull_request_review.submitted", {
      ...changesRequestedBy("private-member"),
      review_state: "approved",
    });

    expect(asked).toEqual([]);
  });
});

const FINISHED_REVIEW_RUN = {
  ...OPEN_REVIEW_RUN,
  id: "done-1",
  outcome: "success",
  finishedAt: "2026-10-26T10:00:00.000Z",
};

describe("floorReviewHandlers on a completed check suite", () => {
  it("starts code-review-recheck for pull request 412 when a check suite completes on its head after a review finished, since a re-check waits for CI", async () => {
    const { deliver, requests } = scene({ runs: [FINISHED_REVIEW_RUN] });

    await deliver("github.check_suite.completed", {
      head_sha: "sha-new",
      pr_numbers: [412],
    });

    expect(writes(requests)).toEqual([
      "/assembly-lines/code-review-recheck/start",
    ]);
  });

  it("records the re-check a completed check suite starts as event:4242, the id of the pull request's author, and as event: when the pull request has no author id", async () => {
    const authored = scene({
      runs: [FINISHED_REVIEW_RUN],
      pull: { ...OPEN_PULL, authorId: 4242 },
    });
    const unauthored = scene({ runs: [FINISHED_REVIEW_RUN] });

    await authored.deliver("github.check_suite.completed", {
      pr_numbers: [412],
    });
    await unauthored.deliver("github.check_suite.completed", {
      pr_numbers: [412],
    });

    expect([
      startedBy(authored.requests),
      startedBy(unauthored.requests),
    ]).toEqual([["event:4242"], ["event:"]]);
  });

  it("starts no first review from a check suite on a pull request no review ran on, and nothing when the suite names no pull request or auto_review is off", async () => {
    const unreviewed = scene();
    const unnamed = scene({ runs: [FINISHED_REVIEW_RUN] });
    const off = scene({ runs: [FINISHED_REVIEW_RUN], autoReview: false });

    await unreviewed.deliver("github.check_suite.completed", {
      pr_numbers: [412],
    });
    await unnamed.deliver("github.check_suite.completed", { pr_numbers: [] });
    await off.deliver("github.check_suite.completed", { pr_numbers: [412] });

    expect([
      writes(unreviewed.requests),
      writes(unnamed.requests),
      writes(off.requests),
    ]).toEqual([[], [], []]);
  });
});

describe("floorReviewHandlers on a push", () => {
  it("starts code-review on a push to an unreviewed pull request and code-review-recheck on a push after a review finished", async () => {
    const first = scene();
    const again = scene({ runs: [FINISHED_REVIEW_RUN] });

    await first.deliver("github.pull_request.synchronize", {});
    await again.deliver("github.pull_request.synchronize", {});

    expect([writes(first.requests), writes(again.requests)]).toEqual([
      ["/assembly-lines/code-review/start"],
      ["/assembly-lines/code-review-recheck/start"],
    ]);
  });
});
