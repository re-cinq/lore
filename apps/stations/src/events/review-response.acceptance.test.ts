import { metrics } from "@opentelemetry/api";
import type { EventHandler } from "@re-cinq/lore-shared/project/events/drain-loop.js";
import { mapGitHubEvent } from "@re-cinq/lore-shared/project/events/github-map.js";
import { startPrometheusMetrics } from "@re-cinq/lore-shared/otel/prometheus-metrics.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildStationHandlers } from "./handlers.js";
import type { ReviewResponseDeps } from "./review-response-handlers.js";
import { stationSubscriptions } from "./subscriptions.js";

interface ReviewResponseModule {
  reviewResponseHandlers(deps?: ReviewResponseDeps): Map<string, EventHandler>;
}

const REPO_NAME = "acme/app";
const METRIC_REPO_LABEL = "github.com/acme/app";
const METRIC_NAME = "lore_review_response_seconds";
const REVIEW_REQUESTED_EVENT = "github.pull_request.review_requested";
const REVIEW_SUBMITTED_EVENT = "github.pull_request_review.submitted";

describe("lore_review_response_seconds acceptance", () => {
  afterEach(() => {
    vi.useRealTimers();
    metrics.disable();
  });

  it("subscribes to and registers handlers for github.pull_request.review_requested and github.pull_request_review.submitted regardless of floor configuration", () => {
    const subscriptions = stationSubscriptions({}).map((s) => s.eventName);
    const handlers = buildStationHandlers(() => Promise.resolve(null));

    expect({
      subscribedRequested: subscriptions.includes(REVIEW_REQUESTED_EVENT),
      subscribedSubmitted: subscriptions.includes(REVIEW_SUBMITTED_EVENT),
      handlesRequested: handlers.has(REVIEW_REQUESTED_EVENT),
      handlesSubmitted: handlers.has(REVIEW_SUBMITTED_EVENT),
    }).toEqual({
      subscribedRequested: true,
      subscribedSubmitted: true,
      handlesRequested: true,
      handlesSubmitted: true,
    });
  });

  it('observes 5400 under repo="github.com/acme/app" for alice requested at 09:00 and approved at 10:30, records changes_requested, and ignores commented, [bot], and unmatched reviews', async () => {
    const port = 19481;
    const started = startPrometheusMetrics({
      serviceName: "lore-stations",
      port,
    });

    try {
      const mod = await loadReviewResponseModule();
      const handlers = mod.reviewResponseHandlers(createDeps());
      const onRequested = handlers.get(REVIEW_REQUESTED_EVENT)!;
      const onSubmitted = handlers.get(REVIEW_SUBMITTED_EVENT)!;

      await onRequested(
        mappedRequestParams("2026-11-27T09:00:00.000Z", 10, {
          requested_reviewer: { login: "alice" },
        }),
      );
      await onSubmitted(
        mappedReviewParams(10, "alice", "commented", "2026-11-27T09:20:00Z"),
      );
      const afterComment = readHistogramForRepo(
        await scrapeMetrics(port),
        METRIC_NAME,
        METRIC_REPO_LABEL,
      );

      expect(afterComment).toEqual({ count: 0, sum: 0 });

      await onSubmitted(
        mappedReviewParams(10, "alice", "approved", "2026-11-27T10:30:00Z"),
      );
      const afterApprove = readHistogramForRepo(
        await scrapeMetrics(port),
        METRIC_NAME,
        METRIC_REPO_LABEL,
      );

      expect(afterApprove).toEqual({ count: 1, sum: 5400 });

      await onSubmitted(
        mappedReviewParams(10, "alice", "approved", "2026-11-27T11:00:00Z"),
      );
      await onRequested(
        mappedRequestParams("2026-11-27T10:00:00.000Z", 11, {
          requested_reviewer: { login: "dependabot[bot]" },
        }),
      );
      await onSubmitted(
        mappedReviewParams(
          11,
          "dependabot[bot]",
          "approved",
          "2026-11-27T10:15:00Z",
        ),
      );
      await onRequested(
        mappedRequestParams("2026-11-27T12:00:00.000Z", 12, {
          requested_reviewer: { login: "carol" },
        }),
      );
      await onSubmitted(
        mappedReviewParams(
          12,
          "carol",
          "changes_requested",
          "2026-11-27T12:10:00Z",
        ),
      );
      const finalSample = readHistogramForRepo(
        await scrapeMetrics(port),
        METRIC_NAME,
        METRIC_REPO_LABEL,
      );

      expect(finalSample).toEqual({ count: 2, sum: 6000 });
    } finally {
      await started.stop();
    }
  });

  it("keeps the latest request per PR and reviewer and records a team request once for the first team member who reviews", async () => {
    const port = 19482;
    const started = startPrometheusMetrics({
      serviceName: "lore-stations",
      port,
    });

    try {
      const mod = await loadReviewResponseModule();
      const handlers = mod.reviewResponseHandlers(
        createDeps({ platform: ["bob", "carol"] }),
      );
      const onRequested = handlers.get(REVIEW_REQUESTED_EVENT)!;
      const onSubmitted = handlers.get(REVIEW_SUBMITTED_EVENT)!;

      await onRequested(
        mappedRequestParams("2026-11-27T08:00:00.000Z", 20, {
          requested_reviewer: { login: "alice" },
        }),
      );
      await onRequested(
        mappedRequestParams("2026-11-27T09:00:00.000Z", 20, {
          requested_reviewer: { login: "alice" },
        }),
      );
      await onSubmitted(
        mappedReviewParams(20, "alice", "approved", "2026-11-27T10:30:00Z"),
      );
      const afterLatest = readHistogramForRepo(
        await scrapeMetrics(port),
        METRIC_NAME,
        METRIC_REPO_LABEL,
      );

      await onRequested(
        mappedRequestParams("2026-11-27T11:00:00.000Z", 21, {
          requested_team: { slug: "platform", name: "Platform" },
        }),
      );
      await onSubmitted(
        mappedReviewParams(21, "outsider", "approved", "2026-11-27T11:10:00Z"),
      );
      await onSubmitted(
        mappedReviewParams(21, "bob", "approved", "2026-11-27T11:20:00Z"),
      );
      await onSubmitted(
        mappedReviewParams(21, "carol", "approved", "2026-11-27T11:40:00Z"),
      );
      const afterTeam = readHistogramForRepo(
        await scrapeMetrics(port),
        METRIC_NAME,
        METRIC_REPO_LABEL,
      );

      expect({ afterLatest, afterTeam }).toEqual({
        afterLatest: { count: 1, sum: 5400 },
        afterTeam: { count: 2, sum: 6600 },
      });
    } finally {
      await started.stop();
    }
  });
});

async function loadReviewResponseModule(): Promise<ReviewResponseModule> {
  const modulePath = "./review-response-handlers.js";

  return (await import(modulePath)) as ReviewResponseModule;
}

function mappedRequestParams(
  atIso: string,
  prNumber: number,
  extra: Record<string, unknown>,
): Record<string, unknown> {
  vi.useFakeTimers({
    toFake: ["Date"],
    now: Date.parse(atIso),
  });

  const [mapped] = mapGitHubEvent(
    "pull_request",
    {
      action: "review_requested",
      repository: { full_name: REPO_NAME },
      pull_request: { number: prNumber },
      ...extra,
    },
    `del-req-${prNumber}-${atIso}`,
  );

  return mapped?.params ?? {};
}

function mappedReviewParams(
  prNumber: number,
  login: string,
  state: string,
  submittedAt: string,
): Record<string, unknown> {
  const [mapped] = mapGitHubEvent(
    "pull_request_review",
    {
      action: "submitted",
      repository: { full_name: REPO_NAME },
      pull_request: { number: prNumber },
      review: {
        id: prNumber * 100,
        state,
        user: { login },
        author_association: "MEMBER",
        body: "",
        submitted_at: submittedAt,
      },
    },
    `del-rev-${prNumber}-${login}-${submittedAt}`,
  );

  return mapped?.params ?? {};
}

function createDeps(
  teams: Record<string, readonly string[]> = {},
): ReviewResponseDeps {
  const personRequests = new Map<string, string>();
  const teamRequests = new Map<string, string>();

  return {
    requests: {
      async recordRequest(request) {
        const key = `${request.repo}#${request.prNumber}:${request.reviewer}`;

        if (request.isTeam) {
          teamRequests.set(key, request.requestedAt);

          return;
        }
        personRequests.set(key, request.requestedAt);
      },
      async consumePersonRequest(repo, prNumber, reviewer) {
        const key = `${repo}#${prNumber}:${reviewer}`;
        const value = personRequests.get(key) ?? null;

        personRequests.delete(key);

        return value;
      },
      async listTeamRequests(repo, prNumber) {
        const prefix = `${repo}#${prNumber}:`;
        const entries: Array<{ team: string; requestedAt: string }> = [];

        for (const [key, requestedAt] of teamRequests.entries()) {
          if (key.startsWith(prefix)) {
            entries.push({ team: key.slice(prefix.length), requestedAt });
          }
        }

        return entries;
      },
      async consumeTeamRequest(repo, prNumber, team) {
        const key = `${repo}#${prNumber}:${team}`;
        const value = teamRequests.get(key) ?? null;

        teamRequests.delete(key);

        return value;
      },
    },
    isTeamMember: async (_repo, teamSlug, login) =>
      (teams[teamSlug] ?? []).includes(login),
  };
}

async function scrapeMetrics(port: number): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}/metrics`, {
    signal: AbortSignal.timeout(5_000),
  });

  return response.text();
}

function readHistogramForRepo(
  metricsBody: string,
  metricName: string,
  repo: string,
): { count: number; sum: number } {
  const count = readSampleValue(metricsBody, `${metricName}_count`, repo);
  const sum = readSampleValue(metricsBody, `${metricName}_sum`, repo);

  return { count, sum };
}

function readSampleValue(
  metricsBody: string,
  sampleName: string,
  repo: string,
): number {
  const line = metricsBody
    .split("\n")
    .find(
      (entry) =>
        entry.startsWith(`${sampleName}{`) && entry.includes(`repo="${repo}"`),
    );

  if (!line) {
    return 0;
  }
  const valueText = line.slice(line.lastIndexOf("}") + 1).trim();
  const parsed = Number(valueText);

  return Number.isFinite(parsed) ? parsed : 0;
}
