import { afterEach, describe, expect, it } from "vitest";
import { metrics } from "@opentelemetry/api";
import { startPrometheusMetrics } from "@re-cinq/lore-shared/otel/prometheus-metrics.js";
import { mapGitHubEvent } from "@re-cinq/lore-shared/project/events/github-map.js";
import {
  recordedFloor,
  type FloorRequest,
} from "@re-cinq/lore-shared/floor/recorded-floor.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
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
  state: string;
  login: string;
  association: string;
  prNumber: number;
  reviewId?: number;
}

let lastReviewId = 1000;

const REPO = "acme/widgets";
const METRIC_NAME = "lore_review_changes_requested_total";

describe("Gate 2 changes-requested metric on loop pull requests", () => {
  afterEach(() => {
    metrics.disable();
  });

  it("exports lore_review_changes_requested_total labeled by repo on /metrics for changes_requested reviews on a loop pull request", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: 19481,
    });

    try {
      await deliverReview({
        deliveryId: "d-bot-reject",
        branch: "lore/implementation-loop/issue-7",
        state: "changes_requested",
        login: "lore-reviewer[bot]",
        association: "NONE",
        prNumber: 42,
      });
      await deliverReview({
        deliveryId: "d-human-reject",
        branch: "lore/implementation-loop/issue-7",
        state: "changes_requested",
        login: "alice",
        association: "MEMBER",
        prNumber: 42,
      });
      const family = await scrapeCounter(19481, METRIC_NAME);

      expect(summarizeFamily(family)).toEqual({
        hasCounter: true,
        repos: [expect.stringMatching(/^(github\.com\/)?acme\/widgets$/i)],
        values: [2],
      });
    } finally {
      await started.stop();
    }
  });

  it("counts only changes_requested reviews on loop pull requests, ignoring approved reviews and non-loop branches", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: 19482,
    });

    try {
      await deliverReview({
        deliveryId: "d-loop-reject",
        branch: "lore/implementation-loop/issue-7",
        state: "changes_requested",
        login: "lore-reviewer[bot]",
        association: "NONE",
        prNumber: 42,
      });
      await deliverReview({
        deliveryId: "d-loop-approve",
        branch: "lore/implementation-loop/issue-7",
        state: "approved",
        login: "alice",
        association: "MEMBER",
        prNumber: 42,
      });
      await deliverReview({
        deliveryId: "d-non-loop-reject",
        branch: "feat/unrelated",
        state: "changes_requested",
        login: "alice",
        association: "MEMBER",
        prNumber: 43,
      });
      const family = await scrapeCounter(19482, METRIC_NAME);

      expect(summarizeFamily(family)).toEqual({
        hasCounter: true,
        repos: [expect.stringMatching(/^(github\.com\/)?acme\/widgets$/i)],
        values: [1],
      });
    } finally {
      await started.stop();
    }
  });

  it("refuses to count changes_requested reviews whose head branch is missing or only resembles a loop branch", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: 19483,
    });

    try {
      for (const [index, branch] of [
        "feat/lore/implementation-loop/issue-7",
        "lore/implementation-loop/issue-7-extra",
        "lore/implementation-loop/issue-",
        "lore/implementation-loop/issue-x",
        "",
      ].entries()) {
        await deliverReview({
          deliveryId: `d-lookalike-${index}`,
          branch,
          state: "changes_requested",
          login: "alice",
          association: "MEMBER",
          prNumber: 50 + index,
        });
      }
      await deliverReviewWithoutHead(60);
      const family = await scrapeCounter(19483, METRIC_NAME);

      expect(summarizeFamily(family).values).toEqual([]);
    } finally {
      await started.stop();
    }
  });

  it("counts review 77 once when the bus delivers it twice on loop pull request 42", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: 19485,
    });
    const review = {
      branch: "lore/implementation-loop/issue-7",
      state: "changes_requested",
      login: "alice",
      association: "MEMBER",
      prNumber: 42,
      reviewId: 77,
    };

    try {
      await deliverReview({ ...review, deliveryId: "d-first" });
      await deliverReview({ ...review, deliveryId: "d-redelivered" });
      const family = await scrapeCounter(19485, METRIC_NAME);

      expect(summarizeFamily(family).values).toEqual([1]);
    } finally {
      await started.stop();
    }
  });

  it("still counts a changes_requested review on a loop pull request when auto-review is off for the repo", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: 19484,
    });

    try {
      const [mapped] = mapGitHubEvent(
        "pull_request_review",
        {
          action: "submitted",
          repository: { full_name: REPO },
          pull_request: {
            number: 42,
            head: { ref: "lore/implementation-loop/issue-7" },
          },
          review: {
            id: 950,
            state: "changes_requested",
            user: { login: "alice" },
            author_association: "MEMBER",
            body: "Needs changes",
          },
          sender: { id: 101, login: "alice" },
        },
        "d-auto-review-off",
      );
      const handlers = floorReviewHandlers({
        autoReview: async () => false,
        review: async () => {
          throw new Error("review must not start when auto-review is off");
        },
      });

      await handlers.get(mapped.eventName)!(mapped.params);
      const family = await scrapeCounter(19484, METRIC_NAME);

      expect(summarizeFamily(family).values).toEqual([1]);
    } finally {
      await started.stop();
    }
  });
});

async function deliverReviewWithoutHead(prNumber: number): Promise<void> {
  const [mapped] = mapGitHubEvent(
    "pull_request_review",
    {
      action: "submitted",
      repository: { full_name: REPO },
      pull_request: { number: prNumber },
      review: {
        id: 902,
        state: "changes_requested",
        user: { login: "alice" },
        author_association: "MEMBER",
        body: "Needs changes",
      },
      sender: { id: 101, login: "alice" },
    },
    "d-no-head",
  );
  const handlers = buildHandlers("", prNumber);

  await handlers.get(mapped.eventName)!(mapped.params);
}

async function deliverReview(seed: ReviewSeed): Promise<void> {
  const [mapped] = mapGitHubEvent(
    "pull_request_review",
    {
      action: "submitted",
      repository: { full_name: REPO },
      pull_request: {
        number: seed.prNumber,
        head: { ref: seed.branch },
      },
      review: {
        id: seed.reviewId ?? ++lastReviewId,
        state: seed.state,
        user: { login: seed.login },
        author_association: seed.association,
        body: "Needs changes",
      },
      sender: { id: 101, login: seed.login },
    },
    seed.deliveryId,
  );
  const handlers = buildHandlers(seed.branch, seed.prNumber);

  await handlers.get(mapped.eventName)!(mapped.params);
}

function buildHandlers(branch: string, prNumber: number) {
  const recorded = recordedFloor((request) => answerOf(request));

  return floorReviewHandlers({
    autoReview: async () => true,
    review: async (repo) => ({
      floor: recorded.floor,
      runs: new FloorRuns(repo, recorded.floor),
      pulls: {
        get: async () => pullFixture(branch, prNumber),
        comment: async () => {},
        listCommits: async () => [],
        listReviews: async () => [],
        listComments: async () => [],
        listReviewThreads: async () => [],
        listChecks: async () => [],
        netChange: async () => null,
      },
      issues: { get: async () => null },
      checks: { upsertCheckRun: async () => {} },
    }),
  });
}

function pullFixture(branch: string, prNumber: number): PullRef {
  return {
    repo: REPO,
    number: prNumber,
    title: "Loop PR",
    branch,
    state: "open",
    labels: [],
    url: `https://github.com/${REPO}/pull/${prNumber}`,
    author: "lore-agent[bot]",
    draft: false,
    headSha: `sha-head-${prNumber}`,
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
        subjectKey: `review_id:901`,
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
