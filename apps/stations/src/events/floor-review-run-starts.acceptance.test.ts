import { describe, expect, it } from "vitest";
import { mapGitHubEvent } from "@re-cinq/lore-shared/project/events/github-map.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import {
  recordedFloor,
  type FloorRequest,
} from "@re-cinq/lore-shared/floor/recorded-floor.js";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { floorReviewHandlers } from "./floor-review-handlers.js";

const PR_URL = "https://github.com/acme/app/pull/7";

describe("Event-started review runs record event author provenance (FR-215)", () => {
  it("passes started_by event:<author_id> when the GitHub event has a numeric author and event: when the author is absent", async () => {
    const withAuthor = await triggerPrOpened({
      deliveryId: "del-with-author",
      payload: {
        action: "opened",
        repository: { full_name: "acme/app" },
        pull_request: {
          number: 7,
          user: { id: 456, login: "bob" },
        },
        sender: { id: 456, login: "bob" },
      },
      pull: pullFixture("bob"),
    });
    const withoutAuthor = await triggerPrOpened({
      deliveryId: "del-no-author",
      payload: {
        action: "opened",
        repository: { full_name: "acme/app" },
        pull_request: { number: 7 },
      },
      pull: pullFixture(undefined),
    });

    expect({
      withAuthorStartedBy: withAuthor.startItems.started_by,
      withoutAuthorStartedBy: withoutAuthor.startItems.started_by,
    }).toEqual({
      withAuthorStartedBy: { kind: "value", ref: "event:456", by: "lore" },
      withoutAuthorStartedBy: { kind: "value", ref: "event:", by: "lore" },
    });
  });
});

async function triggerPrOpened(input: {
  deliveryId: string;
  payload: Record<string, unknown>;
  pull: PullRef;
}): Promise<{ startItems: Record<string, unknown> }> {
  const [mapped] = mapGitHubEvent(
    "pull_request",
    input.payload,
    input.deliveryId,
  );
  const recorded = recordedFloor((request) => answerOf(request));
  const handlers = floorReviewHandlers({
    autoReview: async () => true,
    review: (repo) =>
      Promise.resolve({
        floor: recorded.floor,
        runs: new FloorRuns(repo, recorded.floor),
        pulls: {
          get: () => Promise.resolve(input.pull),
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

  await handlers.get(mapped.eventName)!(mapped.params);

  const startReq = recorded.requests.find((r) => r.path.endsWith("/start"));

  return (startReq?.body ?? { startItems: {} }) as {
    startItems: Record<string, unknown>;
  };
}

function pullFixture(author: string | undefined): PullRef {
  return {
    repo: "acme/app",
    number: 7,
    title: "Update config",
    branch: "feat/config",
    state: "open",
    labels: [],
    url: PR_URL,
    ...(author ? { author } : {}),
    draft: false,
    headSha: "sha-head-7",
  };
}

function answerOf(request: FloorRequest): unknown {
  if (request.path.startsWith("/assembly-runs?")) {
    return { items: [], nextCursor: null };
  }

  if (request.path.endsWith("/start")) {
    return {
      run: {
        id: "run-event-1",
        lineId: "code-review",
        lineHash: "h1",
        repo: "github.com/acme/app",
        subjectKey: `pr_url:${PR_URL}`,
        startItems: {},
        outcome: null,
        reason: null,
        createdAt: "2026-11-25T10:00:00.000Z",
        finishedAt: null,
      },
      joined: false,
    };
  }

  return undefined;
}
