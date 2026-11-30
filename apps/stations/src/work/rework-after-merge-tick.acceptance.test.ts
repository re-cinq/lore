import { afterEach, describe, expect, it } from "vitest";
import { metrics } from "@opentelemetry/api";
import { startPrometheusMetrics } from "@re-cinq/lore-shared/otel/prometheus-metrics.js";
import { CRON_EMITTERS } from "@re-cinq/lore-shared/scheduler/cron-emitters.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { STATIONS } from "./registry.js";
import type { ReworkAfterMergeTickDeps } from "./rework-after-merge-tick/rework-after-merge-tick.js";

const REPO = "re-cinq/lore";
const OTHER_REPO = "re-cinq/other";
const FIXED_NOW = new Date("2026-11-23T04:00:00.000Z");

interface SeededPull {
  pull: PullRef;
  files: string[];
}

type ReworkAfterMergeTickFn = (
  deps: ReworkAfterMergeTickDeps,
) => Promise<string>;

describe("lore_rework_after_merge_total weekly sweep", () => {
  afterEach(() => {
    metrics.disable();
  });

  it("registers a weekly rework-after-merge sweep in CRON_EMITTERS and STATIONS", () => {
    const emitter = CRON_EMITTERS.find((entry) =>
      entry.name.includes("rework"),
    );
    const eventName = emitter ? `cron.${emitter.name}.tick` : "";
    const station = Object.values(STATIONS).find((mod) =>
      mod.manifest.triggers.some(
        (trigger) =>
          trigger.kind === "event" && trigger.eventNames.includes(eventName),
      ),
    );
    const hasHttpTrigger = Boolean(
      station?.manifest.triggers.some((trigger) => trigger.kind === "http"),
    );

    expect({
      emitterSchedule: emitter?.schedule,
      stationName: station?.manifest.name,
      hasHttpTrigger,
    }).toEqual({
      emitterSchedule: expect.stringMatching(/^\d+\s+\d+\s+\*\s+\*\s+[0-7]$/),
      stationName: expect.stringContaining("rework"),
      hasHttpTrigger: true,
    });
  });

  it("records lore_rework_after_merge_total on /metrics for a merged fix touching files of a change merged within 14 days", async () => {
    const port = 19475;
    const started = startPrometheusMetrics({
      serviceName: "lore-stations",
      port,
    });

    try {
      const reworkAfterMergeTick = await loadReworkAfterMergeTick();
      const deps = makeDeps([
        {
          pull: makePull(REPO, 101, {
            title: "feat: add prompt builder",
            branch: "feat/prompt-builder",
            mergedAt: "2026-11-15T10:00:00.000Z",
          }),
          files: ["src/prompt.ts", "src/prompt.test.ts"],
        },
        {
          pull: makePull(REPO, 102, {
            title: "fix: escape prompt placeholders",
            branch: "fix/prompt-escape",
            labels: ["fix"],
            mergedAt: "2026-11-20T12:00:00.000Z",
          }),
          files: ["src/prompt.ts"],
        },
      ]);

      await reworkAfterMergeTick(deps);

      const body = await (
        await fetch(`http://127.0.0.1:${port}/metrics`, {
          signal: AbortSignal.timeout(5_000),
        })
      ).text();

      expect(body).toMatch(
        /lore_rework_after_merge_total\{[^}]*repo="re-cinq\/lore"[^}]*\} 1/,
      );
    } finally {
      await started.stop();
    }
  });

  it("does not record lore_rework_after_merge_total for fixes outside 14 days, disjoint files, or non-fix PRs", async () => {
    const port = 19476;
    const started = startPrometheusMetrics({
      serviceName: "lore-stations",
      port,
    });

    try {
      const reworkAfterMergeTick = await loadReworkAfterMergeTick();
      const deps = makeDeps([
        {
          pull: makePull(OTHER_REPO, 90, {
            title: "feat: initial router",
            branch: "feat/router",
            mergedAt: "2026-11-01T10:00:00.000Z",
          }),
          files: ["src/router.ts"],
        },
        {
          pull: makePull(OTHER_REPO, 103, {
            title: "fix: handle trailing slash in router",
            branch: "fix/router-slash",
            labels: ["fix"],
            mergedAt: "2026-11-21T10:00:00.000Z",
          }),
          files: ["src/router.ts"],
        },
        {
          pull: makePull(OTHER_REPO, 104, {
            title: "fix: typo in readme",
            branch: "fix/readme-typo",
            labels: ["fix"],
            mergedAt: "2026-11-21T15:00:00.000Z",
          }),
          files: ["README.md"],
        },
        {
          pull: makePull(OTHER_REPO, 105, {
            title: "feat: add cache",
            branch: "feat/cache",
            mergedAt: "2026-11-18T10:00:00.000Z",
          }),
          files: ["src/cache.ts"],
        },
        {
          pull: makePull(OTHER_REPO, 106, {
            title: "feat: extend cache ttl",
            branch: "feat/cache-ttl",
            mergedAt: "2026-11-22T09:00:00.000Z",
          }),
          files: ["src/cache.ts"],
        },
      ]);

      await reworkAfterMergeTick(deps);

      const body = await (
        await fetch(`http://127.0.0.1:${port}/metrics`, {
          signal: AbortSignal.timeout(5_000),
        })
      ).text();

      expect(body).not.toMatch(
        /lore_rework_after_merge_total\{[^}]*repo="re-cinq\/other"/,
      );
    } finally {
      await started.stop();
    }
  });
});

async function loadReworkAfterMergeTick(): Promise<ReworkAfterMergeTickFn> {
  const mod =
    (await import("./rework-after-merge-tick/rework-after-merge-tick.js")) as {
      reworkAfterMergeTick: ReworkAfterMergeTickFn;
    };

  return mod.reworkAfterMergeTick;
}

function makeDeps(seeded: SeededPull[]): ReworkAfterMergeTickDeps {
  const repos = [...new Set(seeded.map((entry) => entry.pull.repo))];

  return {
    repos: async () => repos,
    listMergedSince: async (repo, since) =>
      seeded
        .map((entry) => entry.pull)
        .filter((pull) => pull.repo === repo && (pull.mergedAt ?? "") >= since),
    listFiles: async (repo, prNumber) =>
      seeded.find(
        (entry) => entry.pull.repo === repo && entry.pull.number === prNumber,
      )?.files ?? [],
    now: () => FIXED_NOW,
  };
}

function makePull(
  repo: string,
  number: number,
  options: {
    title: string;
    branch: string;
    mergedAt: string;
    labels?: string[];
  },
): PullRef {
  return {
    repo,
    number,
    title: options.title,
    branch: options.branch,
    state: "merged",
    labels: options.labels ?? [],
    url: `https://github.com/${repo}/pull/${number}`,
    mergedAt: options.mergedAt,
  };
}
