import { afterEach, describe, expect, it } from "vitest";
import { metrics } from "@opentelemetry/api";
import {
  recordedFloor,
  type FloorRequest,
} from "@re-cinq/lore-shared/floor/recorded-floor.js";
import { startPrometheusMetrics } from "@re-cinq/lore-shared/otel/prometheus-metrics.js";
import { mapGitHubEvent } from "@re-cinq/lore-shared/project/events/github-map.js";
import type {
  PullRef,
  PullReview,
  ReviewComment,
  ReviewThread,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { LORE_REVIEW_MARKER } from "@re-cinq/lore-shared/review/lore-review.js";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { floorReviewHandlers } from "./floor-review-handlers.js";

const METRICS_PORT = 19501;

const BASELINE_COUNTERS = new Set([
  "lore_http_requests_total",
  "lore_tool_calls_total",
  "lore_tool_errors_total",
  "lore_retrieval_count_total",
  "lore_retrieval_gap_candidates_total",
  "lore_tasks_created_total",
  "lore_episodes_written_total",
  "lore_context_assembly_total",
  "lore_station_runs_total",
  "lore_bus_deliveries_total",
  "lore_floor_starts_total",
  "lore_webhook_events_total",
  "lore_loop_tickets_total",
  "lore_utopia_mirror_failures_total",
  "lore_llm_calls_total",
  "lore_llm_tokens_total",
  "lore_llm_cost_usd_total",
]);

interface SeededPull {
  pull: PullRef;
  reviews: PullReview[];
  comments: ReviewComment[];
  threads: ReviewThread[];
}

interface MetricSample {
  labels: Record<string, string>;
  value: number;
}

interface MetricFamily {
  name: string;
  kind: string;
  samples: MetricSample[];
}

describe("lore_open_blocking_findings Prometheus metrics on pull request merge", () => {
  afterEach(() => {
    metrics.disable();
  });

  it("exports lore_open_blocking_findings gauge by repo and accumulates a blocking-findings counter when pull requests merge with open review gaps", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: METRICS_PORT,
    });

    try {
      const fixture = createSeededScene();
      const firstMerge = await deliverAndSnapshot(fixture.deliver, {
        repo: "acme/app",
        prNumber: 101,
        outcome: "merged",
        deliveryId: "del-merged-two-gaps",
      });
      const closedWithoutMerge = await deliverAndSnapshot(fixture.deliver, {
        repo: "acme/app",
        prNumber: 102,
        outcome: "closed",
        deliveryId: "del-closed-without-merge",
      });
      const secondMerge = await deliverAndSnapshot(fixture.deliver, {
        repo: "acme/app",
        prNumber: 103,
        outcome: "merged",
        deliveryId: "del-merged-one-gap",
      });
      const cleanRepo = await deliverAndSnapshot(fixture.deliver, {
        repo: "acme/clean",
        prNumber: 104,
        outcome: "merged",
        deliveryId: "del-merged-clean",
      });

      expect({
        firstMerge,
        closedWithoutMerge,
        secondMerge,
        cleanRepo,
      }).toEqual({
        firstMerge: { gauge: 2, counter: 2 },
        closedWithoutMerge: { gauge: 2, counter: 2 },
        secondMerge: { gauge: 1, counter: 3 },
        cleanRepo: { gauge: 0, counter: 0 },
      });
    } finally {
      await started.stop();
    }
  });

  it("resets a repository's lore_open_blocking_findings gauge to 0 without changing its counter when a later pull request merges with no open blocking findings", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: METRICS_PORT + 5,
    });

    try {
      const fixture = createSeededScene();
      const withGaps = await deliverAndSnapshot(
        fixture.deliver,
        {
          repo: "acme/app",
          prNumber: 101,
          outcome: "merged",
          deliveryId: "del-merged-with-gaps",
        },
        METRICS_PORT + 5,
      );
      const afterCleanMerge = await deliverAndSnapshot(
        fixture.deliver,
        {
          repo: "acme/app",
          prNumber: 105,
          outcome: "merged",
          deliveryId: "del-merged-resolved",
        },
        METRICS_PORT + 5,
      );

      expect({ withGaps, afterCleanMerge }).toEqual({
        withGaps: { gauge: 2, counter: 2 },
        afterCleanMerge: { gauge: 0, counter: 2 },
      });
    } finally {
      await started.stop();
    }
  });
});

describe("lore_open_blocking_findings refuses to count what it cannot vouch for", () => {
  afterEach(() => {
    metrics.disable();
  });

  it("records nothing and fails the delivery when GitHub's review threads cannot be read on a merge", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: METRICS_PORT + 1,
    });

    try {
      const deliver = sceneWith({
        threads: async () => {
          throw new Error("GitHub GraphQL 502");
        },
      });

      await expect(
        deliverPrClosed(deliver, {
          repo: "acme/app",
          prNumber: 101,
          outcome: "merged",
          deliveryId: "del-threads-down",
        }),
      ).rejects.toThrow("GitHub GraphQL 502");

      expect(
        snapshotOf(await scrapeMetrics(METRICS_PORT + 1), "acme/app"),
      ).toEqual({ gauge: 0, counter: 0 });
    } finally {
      await started.stop();
    }
  });

  it("records nothing for a close whose merged flag is not the boolean true", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: METRICS_PORT + 2,
    });

    try {
      const handler = floorReviewHandlers(depsWith({})).get(
        "github.pull_request.closed",
      )!;

      await handler({ repo: "acme/app", pr_number: 101, merged: "true" });
      await handler({ repo: "acme/app", pr_number: 101, merged: 1 });
      await handler({ repo: "acme/app", pr_number: 101 });

      expect(
        snapshotOf(await scrapeMetrics(METRICS_PORT + 2), "acme/app"),
      ).toEqual({ gauge: 0, counter: 0 });
    } finally {
      await started.stop();
    }
  });

  it("counts a merge's open blocking findings once when the floor fails the first delivery and the bus retries it", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: METRICS_PORT + 3,
    });

    try {
      let floorDown = true;
      const deliver = sceneWith({
        floor: (request) => {
          if (floorDown && request.path.startsWith("/assembly-runs?")) {
            floorDown = false;

            return new Response("floor unavailable", { status: 503 });
          }

          return floorAnswer(request);
        },
      });
      const merged = {
        repo: "acme/app",
        prNumber: 101,
        outcome: "merged" as const,
        deliveryId: "del-merged-retried",
      };

      await expect(deliverPrClosed(deliver, merged)).rejects.toMatchObject({
        status: 503,
      });
      await deliverPrClosed(deliver, merged);

      expect(
        snapshotOf(await scrapeMetrics(METRICS_PORT + 3), "acme/app"),
      ).toEqual({ gauge: 2, counter: 2 });
    } finally {
      await started.stop();
    }
  });

  it("records nothing and fails the delivery when GitHub's reviews or review comments cannot be read on a merge", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: METRICS_PORT + 4,
    });

    try {
      const reviewsDown = sceneWith({
        reviews: async () => {
          throw new Error("GitHub reviews 502");
        },
      });
      const commentsDown = sceneWith({
        comments: async () => {
          throw new Error("GitHub comments 504");
        },
      });

      await expect(
        deliverPrClosed(reviewsDown, {
          repo: "acme/app",
          prNumber: 101,
          outcome: "merged",
          deliveryId: "del-reviews-down",
        }),
      ).rejects.toThrow("GitHub reviews 502");
      await expect(
        deliverPrClosed(commentsDown, {
          repo: "acme/app",
          prNumber: 101,
          outcome: "merged",
          deliveryId: "del-comments-down",
        }),
      ).rejects.toThrow("GitHub comments 504");

      expect(
        snapshotOf(await scrapeMetrics(METRICS_PORT + 4), "acme/app"),
      ).toEqual({ gauge: 0, counter: 0 });
    } finally {
      await started.stop();
    }
  });
  it("looks up acme/app#101's open review runs to cancel before GitHub's review threads fail to read on its merge", async () => {
    const floorPaths: string[] = [];
    const deliver = sceneWith({
      floor: (request) => {
        floorPaths.push(request.path);

        return floorAnswer(request);
      },
      threads: async () => {
        throw new Error("GitHub GraphQL 502");
      },
    });

    await expect(
      deliverPrClosed(deliver, {
        repo: "acme/app",
        prNumber: 101,
        outcome: "merged",
        deliveryId: "del-threads-down-cancels",
      }),
    ).rejects.toThrow("GitHub GraphQL 502");

    expect(floorPaths).toContainEqual(
      expect.stringMatching(/^\/assembly-runs\?/),
    );
  });

  it("reads no review from GitHub and records nothing when a suspended installation's pull request merges", async () => {
    const started = startPrometheusMetrics({
      serviceName: "stations",
      port: METRICS_PORT + 5,
    });

    try {
      const githubReads: string[] = [];
      const deliver = sceneWith({
        installationActive: async () => false,
        reviews: async () => {
          githubReads.push("reviews");

          return [];
        },
      });

      await deliverPrClosed(deliver, {
        repo: "acme/app",
        prNumber: 101,
        outcome: "merged",
        deliveryId: "del-suspended",
      });

      expect({
        githubReads,
        metrics: snapshotOf(await scrapeMetrics(METRICS_PORT + 5), "acme/app"),
      }).toEqual({ githubReads: [], metrics: { gauge: 0, counter: 0 } });
    } finally {
      await started.stop();
    }
  });
});

interface SceneOverrides {
  reviews?: () => Promise<PullReview[]>;
  comments?: () => Promise<ReviewComment[]>;
  threads?: () => Promise<ReviewThread[]>;
  floor?: (request: FloorRequest) => unknown;
  installationActive?: () => Promise<boolean>;
}

function depsWith(overrides: SceneOverrides) {
  const seeded = twoOpenBlockingFindingsPull("acme/app", 101);
  const recorded = recordedFloor(overrides.floor ?? floorAnswer);

  return {
    autoReview: async () => true,
    installationActive: overrides.installationActive,
    review: async (repo: string) => ({
      floor: recorded.floor,
      runs: new FloorRuns(repo, recorded.floor),
      pulls: {
        get: async () => seeded.pull,
        comment: async () => {},
        listCommits: async () => [],
        listReviews: overrides.reviews ?? (async () => seeded.reviews),
        listComments: overrides.comments ?? (async () => seeded.comments),
        listReviewThreads: overrides.threads ?? (async () => seeded.threads),
        listChecks: async () => [],
        netChange: async () => null,
      },
      issues: { get: async () => null },
      checks: { upsertCheckRun: async () => {} },
    }),
  };
}

function sceneWith(overrides: SceneOverrides) {
  const handlers = floorReviewHandlers(depsWith(overrides));

  return async (eventName: string, params: Record<string, unknown>) => {
    const handler = handlers.get(eventName);

    if (handler) {
      await handler(params);
    }
  };
}

function createSeededScene() {
  const pullsByKey = new Map<string, SeededPull>([
    ["acme/app#101", twoOpenBlockingFindingsPull("acme/app", 101)],
    ["acme/app#102", twoOpenBlockingFindingsPull("acme/app", 102)],
    ["acme/app#103", oneOpenBlockingFindingPull("acme/app", 103)],
    ["acme/app#105", resolvedFindingsPull("acme/app", 105)],
    ["acme/clean#104", resolvedFindingsPull("acme/clean", 104)],
  ]);
  const recorded = recordedFloor((request) => floorAnswer(request));
  const handlers = floorReviewHandlers({
    autoReview: async () => true,
    review: async (repo) => ({
      floor: recorded.floor,
      runs: new FloorRuns(repo, recorded.floor),
      pulls: {
        get: async (prNumber) =>
          pullsByKey.get(`${repo}#${prNumber}`)?.pull ?? null,
        comment: async () => {},
        listCommits: async () => [],
        listReviews: async (prNumber) =>
          pullsByKey.get(`${repo}#${prNumber}`)?.reviews ?? [],
        listComments: async (prNumber) =>
          pullsByKey.get(`${repo}#${prNumber}`)?.comments ?? [],
        listReviewThreads: async (prNumber) =>
          pullsByKey.get(`${repo}#${prNumber}`)?.threads ?? [],
        listChecks: async () => [],
        netChange: async () => null,
      },
      issues: { get: async () => null },
      checks: { upsertCheckRun: async () => {} },
    }),
  });

  const deliver = async (
    eventName: string,
    params: Record<string, unknown>,
  ) => {
    const handler = handlers.get(eventName);

    if (handler) {
      await handler(params);
    }
  };

  return { deliver };
}

async function deliverAndSnapshot(
  deliver: (
    eventName: string,
    params: Record<string, unknown>,
  ) => Promise<void>,
  prClose: {
    repo: string;
    prNumber: number;
    outcome: "merged" | "closed";
    deliveryId: string;
  },
  port = METRICS_PORT,
): Promise<{ gauge: number; counter: number }> {
  await deliverPrClosed(deliver, prClose);

  return snapshotOf(await scrapeMetrics(port), prClose.repo);
}

async function deliverPrClosed(
  deliver: (
    eventName: string,
    params: Record<string, unknown>,
  ) => Promise<void>,
  input: {
    repo: string;
    prNumber: number;
    outcome: "merged" | "closed";
    deliveryId: string;
  },
): Promise<void> {
  const [mapped] = mapGitHubEvent(
    "pull_request",
    {
      action: "closed",
      repository: { full_name: input.repo },
      pull_request: {
        number: input.prNumber,
        merged: input.outcome === "merged",
        head: { ref: `feat/pr-${input.prNumber}` },
        base: { ref: "main" },
      },
    },
    input.deliveryId,
  );

  await deliver(mapped.eventName, mapped.params ?? {});
}

function twoOpenBlockingFindingsPull(repo: string, number: number): SeededPull {
  return {
    pull: pullRef(repo, number),
    reviews: [loreReview(10, "v1/1"), humanReview(20, "alice")],
    comments: [
      inlineComment(1011, 10, "**issue (blocking):** missing null check"),
      inlineComment(1012, 10, "**issue (blocking):** unhandled error path"),
      inlineComment(1013, 10, "**issue (blocking):** typo in guard"),
      inlineComment(1014, 10, "**question (non-blocking):** rename helper?"),
      inlineComment(2011, 20, "looks good to me"),
    ],
    threads: [
      thread("T1011", 1011, "open"),
      thread("T1012", 1012, "open"),
      thread("T1013", 1013, "resolved"),
      thread("T1014", 1014, "open"),
      thread("T2011", 2011, "open"),
    ],
  };
}

function oneOpenBlockingFindingPull(repo: string, number: number): SeededPull {
  return {
    pull: pullRef(repo, number),
    reviews: [loreReview(30, "v2/1")],
    comments: [
      inlineComment(3011, 30, "**issue (blocking):** race condition on close"),
      inlineComment(3012, 30, "**nit:** trailing whitespace"),
    ],
    threads: [thread("T3011", 3011, "open"), thread("T3012", 3012, "open")],
  };
}

function resolvedFindingsPull(repo: string, number: number): SeededPull {
  return {
    pull: pullRef(repo, number),
    reviews: [loreReview(40, "v3/1")],
    comments: [
      inlineComment(4011, 40, "**issue (blocking):** fixed validation"),
      inlineComment(4012, 40, "**question (non-blocking):** split later?"),
    ],
    threads: [thread("T4011", 4011, "resolved"), thread("T4012", 4012, "open")],
  };
}

function pullRef(repo: string, number: number): PullRef {
  return {
    repo,
    number,
    title: `Change #${number}`,
    branch: `feat/pr-${number}`,
    state: "closed",
    labels: [],
    url: `https://github.com/${repo}/pull/${number}`,
    author: "bob",
    draft: false,
    headSha: `sha-${number}`,
  };
}

function loreReview(id: number, runTag: string): PullReview {
  return {
    id,
    state: "CHANGES_REQUESTED",
    body: `### Lore review

${LORE_REVIEW_MARKER}${runTag} -->`,
    user: "lore-reviewer[bot]",
    submitted_at: "2026-11-26T10:00:00Z",
  };
}

function humanReview(id: number, user: string): PullReview {
  return {
    id,
    state: "COMMENTED",
    body: "Minor note",
    user,
    submitted_at: "2026-11-26T10:00:00Z",
  };
}

function inlineComment(
  id: number,
  reviewId: number,
  body: string,
): ReviewComment {
  return {
    id,
    path: "src/handler.ts",
    line: 12,
    body,
    user: "lore-reviewer[bot]",
    created_at: "2026-11-26T10:00:00Z",
    review_id: reviewId,
  };
}

function thread(
  id: string,
  commentId: number,
  state: "open" | "resolved",
): ReviewThread {
  return {
    id,
    isResolved: state === "resolved",
    isOutdated: false,
    comments: [{ databaseId: commentId }],
  };
}

function floorAnswer(request: FloorRequest): unknown {
  if (request.path.startsWith("/assembly-runs?")) {
    return { items: [], nextCursor: null };
  }

  return {};
}

async function scrapeMetrics(port: number): Promise<MetricFamily[]> {
  const response = await fetch(`http://127.0.0.1:${port}/metrics`, {
    signal: AbortSignal.timeout(5_000),
  });
  const body = await response.text();

  return parsePrometheusFamilies(body);
}

function parsePrometheusFamilies(text: string): MetricFamily[] {
  const kinds = new Map<string, string>();
  const samplesByName = new Map<string, MetricSample[]>();

  for (const rawLine of text.split("\n")) {
    parsePrometheusLine(rawLine.trim(), kinds, samplesByName);
  }

  return [...kinds.entries()].map(([name, kind]) => ({
    name,
    kind,
    samples: samplesByName.get(name) ?? [],
  }));
}

function parsePrometheusLine(
  line: string,
  kinds: Map<string, string>,
  samplesByName: Map<string, MetricSample[]>,
): void {
  if (!line) {
    return;
  }

  if (line.startsWith("# TYPE ")) {
    parseTypeLine(line, kinds);

    return;
  }

  if (!line.startsWith("#")) {
    recordSampleLine(line, samplesByName);
  }
}

function parseTypeLine(line: string, kinds: Map<string, string>): void {
  const [, , name, kind] = line.split(/\s+/);

  if (name && kind) {
    kinds.set(name, kind);
  }
}

function recordSampleLine(
  line: string,
  samplesByName: Map<string, MetricSample[]>,
): void {
  const match =
    /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+([0-9.eE+-]+)/.exec(line);

  if (!match) {
    return;
  }
  const name = match[1];
  const samples = samplesByName.get(name) ?? [];

  samples.push({
    labels: parseLabels(match[2] ?? ""),
    value: Number(match[3]),
  });
  samplesByName.set(name, samples);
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

function snapshotOf(
  families: MetricFamily[],
  repo: string,
): { gauge: number; counter: number } {
  return {
    gauge: gaugeValueForRepo(families, repo),
    counter: counterValueForRepo(findCounterFamily(families), repo),
  };
}

function gaugeValueForRepo(families: MetricFamily[], repo: string): number {
  const gaugeFamily = families.find(
    (family) =>
      family.name === "lore_open_blocking_findings" && family.kind === "gauge",
  );
  const sample = gaugeFamily?.samples.find((entry) =>
    repoMatches(entry.labels.repo, repo),
  );

  return sample?.value ?? 0;
}

function findCounterFamily(families: MetricFamily[]): MetricFamily | undefined {
  return families.find(
    (family) =>
      family.kind === "counter" &&
      !BASELINE_COUNTERS.has(family.name) &&
      family.samples.length > 0,
  );
}

function counterValueForRepo(
  family: MetricFamily | undefined,
  repo: string,
): number {
  if (!family) {
    return 0;
  }
  const withRepo = family.samples.filter((sample) =>
    repoMatches(sample.labels.repo, repo),
  );

  if (withRepo.length > 0) {
    return withRepo.reduce((sum, sample) => sum + sample.value, 0);
  }

  const unlabeled = family.samples.filter((sample) => !sample.labels.repo);

  return unlabeled.reduce((sum, sample) => sum + sample.value, 0);
}

function repoMatches(actual: string | undefined, expected: string): boolean {
  if (!actual) {
    return false;
  }

  return (
    actual === expected ||
    actual.toLowerCase() === `github.com/${expected.toLowerCase()}`
  );
}
