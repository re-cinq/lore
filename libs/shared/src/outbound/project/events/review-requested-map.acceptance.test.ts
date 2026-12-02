import { afterEach, describe, expect, it, vi } from "vitest";
import { GITHUB_EVENT_NAMES, mapGitHubEvent } from "./github-map.js";

const REPO = { repository: { full_name: "acme/app" } };
const REQUESTED_AT = "2026-11-27T09:00:00.000Z";
const SUBMITTED_AT = "2026-11-27T10:30:00Z";

describe("review_requested and pull_request_review mapping", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("maps pull_request.review_requested for a reviewer login with pr_number and delivery created_at, and lists it in GITHUB_EVENT_NAMES", () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.parse(REQUESTED_AT),
    });

    const events = mapGitHubEvent(
      "pull_request",
      {
        ...REPO,
        action: "review_requested",
        pull_request: { number: 42 },
        requested_reviewer: { login: "alice" },
      },
      "del-req-1",
    );

    expect({
      inRegistry: GITHUB_EVENT_NAMES.includes(
        "github.pull_request.review_requested",
      ),
      events,
    }).toEqual({
      inRegistry: true,
      events: [
        {
          eventName: "github.pull_request.review_requested",
          source: "github",
          params: expect.objectContaining({
            repo: "acme/app",
            pr_number: 42,
            requested_reviewer: "alice",
            created_at: REQUESTED_AT,
          }),
          dedupeKey: "github:del-req-1",
        },
      ],
    });
  });

  it("maps pull_request.review_requested for a requested team and carries submitted_at on pull_request_review.submitted", () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.parse(REQUESTED_AT),
    });

    const teamEvents = mapGitHubEvent(
      "pull_request",
      {
        ...REPO,
        action: "review_requested",
        pull_request: { number: 42 },
        requested_team: { slug: "platform", name: "Platform" },
      },
      "del-req-2",
    );
    const reviewEvents = mapGitHubEvent(
      "pull_request_review",
      {
        ...REPO,
        action: "submitted",
        pull_request: { number: 42 },
        review: {
          id: 900,
          state: "approved",
          user: { login: "alice" },
          author_association: "MEMBER",
          body: "",
          submitted_at: SUBMITTED_AT,
        },
      },
      "del-rev-1",
    );

    const teamEvent = teamEvents.find(
      (ev) => ev.eventName === "github.pull_request.review_requested",
    );
    const reviewEvent = reviewEvents.find(
      (ev) => ev.eventName === "github.pull_request_review.submitted",
    );

    expect(teamEvent).toMatchObject({
      eventName: "github.pull_request.review_requested",
      params: {
        repo: "acme/app",
        pr_number: 42,
        created_at: REQUESTED_AT,
      },
    });
    expect(teamSlugOf(teamEvent?.params.requested_team)).toBe("platform");
    expect(reviewEvent?.params.submitted_at).toBe(SUBMITTED_AT);
  });

  it("carries both the reviewer login and the team slug when a request names both", () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.parse(REQUESTED_AT),
    });

    const events = mapGitHubEvent(
      "pull_request",
      {
        ...REPO,
        action: "review_requested",
        pull_request: { number: 7 },
        requested_reviewer: { login: "alice" },
        requested_team: { slug: "platform" },
      },
      "del-req-both",
    );
    const requested = events.find(
      (ev) => ev.eventName === "github.pull_request.review_requested",
    );

    expect(requested?.params).toMatchObject({
      repo: "acme/app",
      pr_number: 7,
      requested_reviewer: "alice",
      requested_team: "platform",
      created_at: REQUESTED_AT,
    });
  });

  it("maps no review_requested event when the request names neither a reviewer nor a team", () => {
    const events = mapGitHubEvent(
      "pull_request",
      {
        ...REPO,
        action: "review_requested",
        pull_request: { number: 7 },
      },
      "del-req-none",
    );

    expect(
      events.filter(
        (ev) => ev.eventName === "github.pull_request.review_requested",
      ),
    ).toEqual([]);
  });
});

function teamSlugOf(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }

  if (typeof value === "object" && value !== null && "slug" in value) {
    return typeof value.slug === "string" ? value.slug : null;
  }

  return null;
}
