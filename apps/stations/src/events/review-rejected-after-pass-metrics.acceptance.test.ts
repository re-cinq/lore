import { afterEach, describe, expect, it } from "vitest";
import { metrics } from "@opentelemetry/api";
import { startPrometheusMetrics } from "@re-cinq/lore-shared/otel/prometheus-metrics.js";
import { mapGitHubEvent } from "@re-cinq/lore-shared/project/events/github-map.js";
import {
  recordedFloor,
  type FloorRequest,
} from "@re-cinq/lore-shared/floor/recorded-floor.js";
import type {
  CheckRun,
  PullRef,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { floorReviewHandlers } from "./floor-review-handlers.js";

interface CounterSample {
  labels: Record<string, string>;
  value: number;
}

interface CounterFamily {
  name: string;
  samples: CounterSample[];
}

interface ReviewSeed {
  deliveryId: string;
  branch: string;
  headSha: string;
  reviewCommitId?: string | null;
  state: string;
  login: string;
  association: string;
  prNumber: number;
  checksByRef: Record<string, CheckRun[]>;
}

const REPO = "acme/widgets";
const METRIC_NAME = "lore_review_rejected_after_pass_total";

describe("Human changes-requested metric after lore/code-review pass", () => {
  afterEach(() => {
    metrics.disable();
  });

  it("exports lore_review_rejected_after_pass_total labeled by repo on /metrics when a human submits changes_requested after lore/code-review passed on the same head", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: 19491,
    });

    try {
      await deliverReview({
        deliveryId: "d-rejected-after-pass",
        branch: "feat/widget-auth",
        headSha: "sha-pass-42",
        state: "changes_requested",
        login: "alice",
        association: "MEMBER",
        prNumber: 42,
        checksByRef: {
          "sha-pass-42": [
            {
              id: 10,
              name: "lore/code-review",
              status: "completed",
              conclusion: "success",
            },
          ],
        },
      });
      const family = await scrapeCounter(19491, METRIC_NAME);

      expect(summarizeFamily(family)).toEqual({
        hasCounter: true,
        repos: [expect.stringMatching(/^(github\.com\/)?acme\/widgets$/i)],
        values: [1],
      });
    } finally {
      await started.stop();
    }
  });

  it("ignores changes_requested reviews when lore/code-review passed only on an earlier head or did not pass on the reviewed head", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: 19492,
    });

    try {
      await deliverReview({
        deliveryId: "d-passed-earlier-head",
        branch: "feat/widget-cache",
        headSha: "sha-new-43",
        state: "changes_requested",
        login: "alice",
        association: "MEMBER",
        prNumber: 43,
        checksByRef: {
          "sha-old-43": [
            {
              id: 11,
              name: "lore/code-review",
              status: "completed",
              conclusion: "success",
            },
          ],
          "sha-new-43": [
            {
              id: 12,
              name: "build",
              status: "completed",
              conclusion: "success",
            },
          ],
        },
      });
      await deliverReview({
        deliveryId: "d-passed-only-on-newer-head",
        branch: "feat/widget-race",
        headSha: "sha-newer-pass-43b",
        reviewCommitId: "sha-reviewed-no-pass-43b",
        state: "changes_requested",
        login: "alice",
        association: "MEMBER",
        prNumber: 430,
        checksByRef: {
          "sha-reviewed-no-pass-43b": [
            {
              id: 110,
              name: "build",
              status: "completed",
              conclusion: "success",
            },
          ],
          "sha-newer-pass-43b": [
            {
              id: 111,
              name: "lore/code-review",
              status: "completed",
              conclusion: "success",
            },
          ],
        },
      });
      await deliverReview({
        deliveryId: "d-neutral-verdict",
        branch: "feat/widget-router",
        headSha: "sha-neutral-44",
        state: "changes_requested",
        login: "alice",
        association: "MEMBER",
        prNumber: 44,
        checksByRef: {
          "sha-neutral-44": [
            {
              id: 13,
              name: "lore/code-review",
              status: "completed",
              conclusion: "neutral",
            },
          ],
        },
      });
      await deliverReview({
        deliveryId: "d-in-progress-review",
        branch: "feat/widget-metrics",
        headSha: "sha-pending-45",
        state: "changes_requested",
        login: "alice",
        association: "MEMBER",
        prNumber: 45,
        checksByRef: {
          "sha-pending-45": [
            {
              id: 14,
              name: "lore/code-review",
              status: "in_progress",
              conclusion: null,
            },
          ],
        },
      });
      const family = await scrapeCounter(19492, METRIC_NAME);

      expect(summarizeFamily(family).values).toEqual([]);
    } finally {
      await started.stop();
    }
  });

  it("counts only human changes_requested reviews, ignoring approved reviews and bot reviews after lore/code-review passed", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: 19493,
    });

    try {
      await deliverReview({
        deliveryId: "d-human-approved",
        branch: "feat/widget-search",
        headSha: "sha-pass-46",
        state: "approved",
        login: "alice",
        association: "MEMBER",
        prNumber: 46,
        checksByRef: {
          "sha-pass-46": [
            {
              id: 15,
              name: "lore/code-review",
              status: "completed",
              conclusion: "success",
            },
          ],
        },
      });
      await deliverReview({
        deliveryId: "d-bot-rejected",
        branch: "feat/widget-alerts",
        headSha: "sha-pass-47",
        state: "changes_requested",
        login: "other-app[bot]",
        association: "NONE",
        prNumber: 47,
        checksByRef: {
          "sha-pass-47": [
            {
              id: 16,
              name: "lore/code-review",
              status: "completed",
              conclusion: "success",
            },
          ],
        },
      });
      await deliverReview({
        deliveryId: "d-human-rejected",
        branch: "lore/implementation-loop/issue-7",
        headSha: "sha-pass-48",
        state: "changes_requested",
        login: "alice",
        association: "MEMBER",
        prNumber: 48,
        checksByRef: {
          "sha-pass-48": [
            {
              id: 17,
              name: "lore/code-review",
              status: "completed",
              conclusion: "success",
            },
          ],
        },
      });
      const family = await scrapeCounter(19493, METRIC_NAME);

      expect(summarizeFamily(family)).toEqual({
        hasCounter: true,
        repos: [expect.stringMatching(/^(github\.com\/)?acme\/widgets$/i)],
        values: [1],
      });
    } finally {
      await started.stop();
    }
  });

  it("checks lore/code-review on the reviewed commit even after a newer head is pushed, and falls back to the pull request head when review_commit_id is absent", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: 19495,
    });

    try {
      await deliverReview({
        deliveryId: "d-reviewed-commit-passed-before-push",
        branch: "feat/widget-stale-head",
        headSha: "sha-newer-unreviewed-49",
        reviewCommitId: "sha-reviewed-pass-49",
        state: "changes_requested",
        login: "alice",
        association: "MEMBER",
        prNumber: 49,
        checksByRef: {
          "sha-reviewed-pass-49": [
            {
              id: 18,
              name: "lore/code-review",
              status: "completed",
              conclusion: "success",
            },
          ],
        },
      });
      await deliverReview({
        deliveryId: "d-fallback-pull-head",
        branch: "feat/widget-fallback",
        headSha: "sha-fallback-pass-51",
        reviewCommitId: null,
        state: "changes_requested",
        login: "alice",
        association: "MEMBER",
        prNumber: 51,
        checksByRef: {
          "sha-fallback-pass-51": [
            {
              id: 19,
              name: "lore/code-review",
              status: "completed",
              conclusion: "success",
            },
          ],
        },
      });
      const family = await scrapeCounter(19495, METRIC_NAME);

      expect(summarizeFamily(family)).toEqual({
        hasCounter: true,
        repos: [expect.stringMatching(/^(github\.com\/)?acme\/widgets$/i)],
        values: [2],
      });
    } finally {
      await started.stop();
    }
  });
});

describe("rejected-after-pass metric when GitHub fails or answers nothing", () => {
  afterEach(() => {
    metrics.disable();
  });

  const passedSeed: ReviewSeed = {
    deliveryId: "d-upstream",
    branch: "feat/widget-upstream",
    headSha: "sha-pass-50",
    state: "changes_requested",
    login: "alice",
    association: "MEMBER",
    prNumber: 50,
    checksByRef: {
      "sha-pass-50": [
        {
          id: 20,
          name: "lore/code-review",
          status: "completed",
          conclusion: "success",
        },
      ],
    },
  };

  it.each([
    {
      upstream: "pulls.get throws",
      reviewCommitId: null,
      pulls: {
        get: async () => {
          throw new Error("GitHub 502");
        },
      },
    },
    {
      upstream: "pulls.get answers no pull request",
      reviewCommitId: null,
      pulls: { get: async () => null },
    },
    {
      upstream: "listChecks throws",
      reviewCommitId: "sha-pass-50",
      pulls: {
        listChecks: async () => {
          throw new Error("GitHub timeout");
        },
      },
    },
    {
      upstream: "listChecks answers something that is not a check list",
      reviewCommitId: "sha-pass-50",
      pulls: {
        listChecks: async () => ({ message: "Not Found" }) as never,
      },
    },
  ])(
    "counts nothing and still reaches the review flow when $upstream",
    async ({ pulls, reviewCommitId }) => {
      const started = startPrometheusMetrics({
        serviceName: "stations",
        port: 19494,
      });

      try {
        let autoReviewAsked = false;
        const seed = { ...passedSeed, reviewCommitId };
        const handlers = floorReviewHandlers({
          ...handlerDeps(seed, pulls),
          autoReview: async () => {
            autoReviewAsked = true;

            return false;
          },
        });
        const [mapped] = reviewEvent(seed);

        await expect(
          handlers.get(mapped.eventName)!(mapped.params),
        ).resolves.toBeUndefined();
        const family = await scrapeCounter(19494, METRIC_NAME);

        expect({
          autoReviewAsked,
          values: summarizeFamily(family).values,
        }).toEqual({ autoReviewAsked: true, values: [] });
      } finally {
        await started.stop();
      }
    },
  );
});

async function deliverReview(seed: ReviewSeed): Promise<void> {
  const [mapped] = reviewEvent(seed);
  const handlers = buildHandlers(seed);

  await handlers.get(mapped.eventName)!(mapped.params);
}

function reviewEvent(seed: ReviewSeed) {
  return mapGitHubEvent(
    "pull_request_review",
    {
      action: "submitted",
      repository: { full_name: REPO },
      pull_request: {
        number: seed.prNumber,
        head: { ref: seed.branch, sha: seed.headSha },
      },
      review: {
        id: 901,
        state: seed.state,
        ...reviewCommitField(seed),
        user: { login: seed.login },
        author_association: seed.association,
        body: "Needs changes",
      },
      sender: { id: 101, login: seed.login },
    },
    seed.deliveryId,
  );
}

function reviewCommitField(seed: ReviewSeed): { commit_id?: string } {
  if (seed.reviewCommitId === null) {
    return {};
  }

  return { commit_id: seed.reviewCommitId ?? seed.headSha };
}

function buildHandlers(seed: ReviewSeed) {
  return floorReviewHandlers(handlerDeps(seed));
}

type FloorReviewDeps = Parameters<typeof floorReviewHandlers>[0];
type ReviewPorts = Awaited<ReturnType<FloorReviewDeps["review"]>>;

function handlerDeps(
  seed: ReviewSeed,
  pullsOverride: Partial<ReviewPorts["pulls"]> = {},
): FloorReviewDeps {
  const recorded = recordedFloor((request) => answerOf(request));

  return {
    autoReview: async () => true,
    review: async (repo: string) => ({
      floor: recorded.floor,
      runs: new FloorRuns(repo, recorded.floor),
      pulls: {
        get: async () => pullFixture(seed),
        comment: async () => {},
        listCommits: async () => [],
        listReviews: async () => [],
        listComments: async () => [],
        listReviewThreads: async () => [],
        listChecks: async (ref) => seed.checksByRef[ref] ?? [],
        netChange: async () => null,
        ...pullsOverride,
      },
      issues: { get: async () => null },
      checks: { upsertCheckRun: async () => {} },
    }),
  };
}

function pullFixture(seed: ReviewSeed): PullRef {
  return {
    repo: REPO,
    number: seed.prNumber,
    title: "Widget PR",
    branch: seed.branch,
    state: "open",
    labels: [],
    url: `https://github.com/${REPO}/pull/${seed.prNumber}`,
    author: "lore-agent[bot]",
    draft: false,
    headSha: seed.headSha,
  };
}

function answerOf(request: FloorRequest): unknown {
  if (request.path.startsWith("/assembly-runs?")) {
    return { items: [], nextCursor: null };
  }

  if (request.path.endsWith("/start")) {
    return {
      run: {
        id: "run-reply-1",
        lineId: "code-review-reply",
        lineHash: "h1",
        repo: `github.com/${REPO}`,
        subjectKey: "review_id:901",
        startItems: {},
        outcome: null,
        reason: null,
        createdAt: "2026-11-26T10:00:00.000Z",
        finishedAt: null,
      },
      joined: false,
    };
  }

  return undefined;
}

async function scrapeCounter(
  port: number,
  name: string,
): Promise<CounterFamily | undefined> {
  const response = await fetch(`http://127.0.0.1:${port}/metrics`, {
    signal: AbortSignal.timeout(5_000),
  });
  const metricsText = await response.text();

  return parsePrometheusCounters(metricsText).find(
    (family) => family.name === name,
  );
}

function summarizeFamily(family: CounterFamily | undefined) {
  return {
    hasCounter: Boolean(family),
    repos: family ? family.samples.map((sample) => sample.labels.repo) : [],
    values: family ? family.samples.map((sample) => sample.value) : [],
  };
}

function parsePrometheusCounters(text: string): CounterFamily[] {
  const families = new Map<string, CounterSample[]>();
  const counterNames = new Set<string>();

  for (const line of text.split("\n")) {
    recordPrometheusLine(line.trim(), counterNames, families);
  }

  return [...counterNames].map((name) => ({
    name,
    samples: families.get(name) ?? [],
  }));
}

function recordPrometheusLine(
  line: string,
  counterNames: Set<string>,
  families: Map<string, CounterSample[]>,
): void {
  if (!line) {
    return;
  }
  const counterName = counterNameOfTypeHeader(line);

  if (counterName) {
    counterNames.add(counterName);

    return;
  }

  if (!line.startsWith("#")) {
    parseSampleLine(line, families);
  }
}

function counterNameOfTypeHeader(line: string): string | null {
  if (!line.startsWith("# TYPE ")) {
    return null;
  }
  const [, , name, kind] = line.split(/\s+/);

  return name && kind === "counter" ? name : null;
}

function parseSampleLine(
  line: string,
  families: Map<string, CounterSample[]>,
): void {
  const match =
    /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+([0-9.eE+-]+)/.exec(line);

  if (!match) {
    return;
  }
  const name = match[1];
  const rawLabels = match[2] ?? "";
  const value = Number(match[3]);
  const samples = families.get(name) ?? [];

  samples.push({ labels: parseLabels(rawLabels), value });
  families.set(name, samples);
}

function parseLabels(rawLabels: string): Record<string, string> {
  const labels: Record<string, string> = {};

  for (const match of rawLabels.matchAll(
    /([a-zA-Z_][a-zA-Z0-9_]*)="([^"]*)"/g,
  )) {
    labels[match[1]] = match[2];
  }

  return labels;
}
