import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  reviewResponseHandlers,
  type ReviewRequestInput,
  type ReviewResponseDeps,
} from "./review-response-handlers.js";

const recorded = vi.hoisted(() => [] as Array<[string, number]>);

vi.mock("@re-cinq/lore-shared/otel/metrics.js", () => ({
  recordReviewResponse: (repo: string, seconds: number) => {
    recorded.push([repo, seconds]);
  },
}));

const REQUESTED = "github.pull_request.review_requested";
const SUBMITTED = "github.pull_request_review.submitted";

function memoryDeps(
  isTeamMember: ReviewResponseDeps["isTeamMember"] = async () => false,
): ReviewResponseDeps & { writes: ReviewRequestInput[] } {
  const writes: ReviewRequestInput[] = [];
  const personRows = new Map<string, ReviewRequestInput>();
  const teamRows = new Map<string, ReviewRequestInput>();
  const key = (repo: string, pr: number, who: string) => `${repo}#${pr}:${who}`;
  const take = (
    store: Map<string, ReviewRequestInput>,
    k: string,
    submittedAt: string,
  ) => {
    const row = store.get(k);

    if (!row || Date.parse(row.requestedAt) > Date.parse(submittedAt)) {
      return null;
    }
    store.delete(k);

    return row.requestedAt;
  };

  return {
    writes,
    isTeamMember,
    requests: {
      async recordRequest(r) {
        writes.push(r);
        const store = r.isTeam ? teamRows : personRows;

        store.set(key(r.repo, r.prNumber, r.reviewer), r);
      },
      consumePersonRequest: async (repo, pr, who, submittedAt) =>
        take(personRows, key(repo, pr, who), submittedAt),
      listTeamRequests: async (repo, pr, submittedAt) =>
        [...teamRows.values()]
          .filter(
            (r) =>
              r.repo === repo &&
              r.prNumber === pr &&
              Date.parse(r.requestedAt) <= Date.parse(submittedAt),
          )
          .map((r) => ({ team: r.reviewer, requestedAt: r.requestedAt })),
      consumeTeamRequest: async (repo, pr, team, submittedAt) =>
        take(teamRows, key(repo, pr, team), submittedAt),
    },
  };
}

function review(
  repo: string,
  pr: number,
  author: string,
  submittedAt: unknown,
): Record<string, unknown> {
  return {
    repo,
    pr_number: pr,
    review_state: "approved",
    review_author: author,
    submitted_at: submittedAt,
  };
}

describe("review-response handlers refusals", () => {
  beforeEach(() => {
    recorded.length = 0;
  });

  it("does not answer a request with a review on another repository or another pull request", async () => {
    const handlers = reviewResponseHandlers(memoryDeps());

    await handlers.get(REQUESTED)!({
      repo: "acme/app",
      pr_number: 30,
      requested_reviewer: "alice",
      created_at: "2026-11-27T09:00:00.000Z",
    });
    await handlers.get(SUBMITTED)!(
      review("acme/other", 30, "alice", "2026-11-27T09:10:00Z"),
    );
    await handlers.get(SUBMITTED)!(
      review("acme/app", 31, "alice", "2026-11-27T09:20:00Z"),
    );
    const beforeOwn = [...recorded];

    await handlers.get(SUBMITTED)!(
      review("acme/app", 30, "alice", "2026-11-27T09:30:00Z"),
    );

    expect({ beforeOwn, after: recorded }).toEqual({
      beforeOwn: [],
      after: [["acme/app", 1800]],
    });
  });

  it("does not answer a person's request with a review by someone else", async () => {
    const handlers = reviewResponseHandlers(memoryDeps());

    await handlers.get(REQUESTED)!({
      repo: "acme/app",
      pr_number: 32,
      requested_reviewer: "alice",
      created_at: "2026-11-27T09:00:00.000Z",
    });
    await handlers.get(SUBMITTED)!(
      review("acme/app", 32, "mallory", "2026-11-27T09:10:00Z"),
    );

    expect(recorded).toEqual([]);
  });

  it("records nothing for a submitted_at that is missing, not a date, or before the request", async () => {
    const handlers = reviewResponseHandlers(memoryDeps());

    for (const [pr, submittedAt] of [
      [40, undefined],
      [41, "not-a-date"],
      [42, "2026-11-27T08:00:00Z"],
    ] as const) {
      await handlers.get(REQUESTED)!({
        repo: "acme/app",
        pr_number: pr,
        requested_reviewer: "alice",
        created_at: "2026-11-27T09:00:00.000Z",
      });
      await handlers.get(SUBMITTED)!(
        review("acme/app", pr, "alice", submittedAt),
      );
    }

    expect(recorded).toEqual([]);
  });

  it("records 1800 for alice's 09:30 approval of acme/app#44 after her not-a-date review left the 09:00 request in place", async () => {
    const handlers = reviewResponseHandlers(memoryDeps());

    await handlers.get(REQUESTED)!({
      repo: "acme/app",
      pr_number: 44,
      requested_reviewer: "alice",
      created_at: "2026-11-27T09:00:00.000Z",
    });
    await handlers.get(SUBMITTED)!(
      review("acme/app", 44, "alice", "not-a-date"),
    );
    await handlers.get(SUBMITTED)!(
      review("acme/app", 44, "alice", "2026-11-27T09:30:00Z"),
    );

    expect(recorded).toEqual([["acme/app", 1800]]);
  });

  it("records 1800 for a platform member's 09:30 approval of acme/app#45 after an 08:00 review left the 09:00 person and team requests in place", async () => {
    const handlers = reviewResponseHandlers(
      memoryDeps(async (_repo, _team, login) => login === "bob"),
    );

    await handlers.get(REQUESTED)!({
      repo: "acme/app",
      pr_number: 45,
      requested_reviewer: "alice",
      created_at: "2026-11-27T09:00:00.000Z",
    });
    await handlers.get(REQUESTED)!({
      repo: "acme/app",
      pr_number: 45,
      requested_team: "platform",
      created_at: "2026-11-27T09:00:00.000Z",
    });
    await handlers.get(SUBMITTED)!(
      review("acme/app", 45, "alice", "2026-11-27T08:00:00Z"),
    );
    await handlers.get(SUBMITTED)!(
      review("acme/app", 45, "bob", "2026-11-27T08:00:00Z"),
    );
    await handlers.get(SUBMITTED)!(
      review("acme/app", 45, "alice", "2026-11-27T09:30:00Z"),
    );
    await handlers.get(SUBMITTED)!(
      review("acme/app", 45, "bob", "2026-11-27T09:30:00Z"),
    );

    expect(recorded).toEqual([
      ["acme/app", 1800],
      ["acme/app", 1800],
    ]);
  });

  it("records nothing for a review with no author or no state", async () => {
    const handlers = reviewResponseHandlers(memoryDeps());

    await handlers.get(REQUESTED)!({
      repo: "acme/app",
      pr_number: 43,
      requested_reviewer: "alice",
      created_at: "2026-11-27T09:00:00.000Z",
    });
    await handlers.get(SUBMITTED)!({
      repo: "acme/app",
      pr_number: 43,
      review_state: "approved",
      submitted_at: "2026-11-27T09:10:00Z",
    });
    await handlers.get(SUBMITTED)!({
      repo: "acme/app",
      pr_number: 43,
      review_author: "alice",
      submitted_at: "2026-11-27T09:10:00Z",
    });

    expect(recorded).toEqual([]);
  });

  it("answers a request with a review whose state is upper-case APPROVED or CHANGES_REQUESTED", async () => {
    const handlers = reviewResponseHandlers(memoryDeps());

    await handlers.get(REQUESTED)!({
      repo: "acme/app",
      pr_number: 70,
      requested_reviewer: "alice",
      created_at: "2026-11-27T09:00:00.000Z",
    });
    await handlers.get(SUBMITTED)!({
      ...review("acme/app", 70, "alice", "2026-11-27T09:10:00Z"),
      review_state: "APPROVED",
    });
    await handlers.get(REQUESTED)!({
      repo: "acme/app",
      pr_number: 71,
      requested_reviewer: "carol",
      created_at: "2026-11-27T10:00:00.000Z",
    });
    await handlers.get(SUBMITTED)!({
      ...review("acme/app", 71, "carol", "2026-11-27T10:05:00Z"),
      review_state: "CHANGES_REQUESTED",
    });

    expect(recorded).toEqual([
      ["acme/app", 600],
      ["acme/app", 300],
    ]);
  });

  it("writes no request for a review_requested event naming neither a reviewer nor a team", async () => {
    const deps = memoryDeps();

    await reviewResponseHandlers(deps).get(REQUESTED)!({
      repo: "acme/app",
      pr_number: 50,
      created_at: "2026-11-27T09:00:00.000Z",
    });

    expect(deps.writes).toEqual([]);
  });

  it("resolves the delivery, records nothing and keeps the team request when the team-member lookup fails", async () => {
    const deps = memoryDeps(async () => {
      throw new Error("GitHub 502");
    });
    const handlers = reviewResponseHandlers(deps);

    await handlers.get(REQUESTED)!({
      repo: "acme/app",
      pr_number: 60,
      requested_team: "platform",
      created_at: "2026-11-27T09:00:00.000Z",
    });
    const outcome = await handlers.get(SUBMITTED)!(
      review("acme/app", 60, "bob", "2026-11-27T09:10:00Z"),
    ).then(
      () => "resolved",
      () => "rejected",
    );

    expect({
      outcome,
      recorded,
      left: await deps.requests.listTeamRequests(
        "acme/app",
        60,
        "2026-11-27T09:10:00Z",
      ),
    }).toEqual({
      outcome: "resolved",
      recorded: [],
      left: [{ team: "platform", requestedAt: "2026-11-27T09:00:00.000Z" }],
    });
  });

  it("records a person request when review_requested names both a reviewer and a team", async () => {
    const deps = memoryDeps();

    await reviewResponseHandlers(deps).get(REQUESTED)!({
      repo: "acme/app",
      pr_number: 51,
      requested_reviewer: "alice",
      requested_team: "platform",
      created_at: "2026-11-27T09:00:00.000Z",
    });

    expect(deps.writes).toEqual([
      {
        repo: "acme/app",
        prNumber: 51,
        reviewer: "alice",
        isTeam: false,
        requestedAt: "2026-11-27T09:00:00.000Z",
      },
    ]);
  });
});
