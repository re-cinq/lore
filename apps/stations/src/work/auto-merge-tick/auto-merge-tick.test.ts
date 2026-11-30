import { describe, expect, it } from "vitest";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import {
  autoMergeTick,
  enabledMergeRepos,
  headKey,
  RETRY_AFTER_MS,
  type AutoMergeTickDeps,
  type SettledRun,
} from "./auto-merge-tick.js";

const REPO = "acme/widgets";

const pull = (number: number, over: Partial<PullRef> = {}): PullRef => ({
  repo: REPO,
  number,
  title: `Change ${number}`,
  branch: `b${number}`,
  state: "open",
  labels: [],
  url: `https://github.com/${REPO}/pull/${number}`,
  draft: false,
  headRepo: REPO,
  ...over,
});

const NOW = Date.parse("2026-11-30T12:00:00Z");
const MINUTE = 60_000;

const settledOn = (
  number: number,
  sha: string,
  minutesAgo = 600,
): [string, SettledRun] => [
  headKey(`https://github.com/${REPO}/pull/${number}`, sha),
  {
    id: `run-${number}`,
    finishedAt: new Date(NOW - minutesAgo * MINUTE).toISOString(),
  },
];

function scene(opts: {
  pulls: PullRef[];
  passed?: number[];
  open?: string[];
  settled?: [string, SettledRun][];
  failedOutside?: string[];
  repos?: string[];
}) {
  const started: number[] = [];
  const startedIn: Record<string, number[]> = {};
  const judged: string[] = [];
  const reviewAsked: number[] = [];
  const deps: AutoMergeTickDeps = {
    repos: async () => opts.repos ?? [REPO],
    openPulls: async (repo) => opts.pulls.filter((p) => p.repo === repo),
    reviewPassed: async (_repo, p) => {
      reviewAsked.push(p.number);

      return (opts.passed ?? []).includes(p.number);
    },
    workedPulls: async () => ({
      open: new Set(opts.open ?? []),
      settled: new Map(opts.settled ?? []),
    }),
    failedOutside: async (run) => {
      judged.push(run.id);

      return (opts.failedOutside ?? []).includes(run.id);
    },
    now: () => NOW,
    start: async (repo, p) => {
      started.push(p.number);
      startedIn[repo] = [...(startedIn[repo] ?? []), p.number];
    },
  };

  return { deps, started, startedIn, judged, reviewAsked };
}

describe("autoMergeTick", () => {
  it("starts a run for #1 whose review passed, and none for #2 still unreviewed", async () => {
    const { deps, started } = scene({ pulls: [pull(1), pull(2)], passed: [1] });

    expect({ summary: await autoMergeTick(deps), started }).toEqual({
      summary: "auto-merge-tick: 1 repo(s), started 1 run(s)",
      started: [1],
    });
  });

  it("skips a draft, a fork's pull request, and one a run is already working", async () => {
    const { deps, started } = scene({
      pulls: [
        pull(3, { draft: true }),
        pull(4, { headRepo: "someone/widgets" }),
        pull(5),
      ],
      passed: [3, 4, 5],
      open: [`https://github.com/${REPO}/pull/5`],
    });

    await autoMergeTick(deps);

    expect(started).toEqual([]);
  });

  it("leaves #6, whose head def a settled run already worked, and starts #7, pushed to since its run", async () => {
    const { deps, started } = scene({
      pulls: [pull(6, { headSha: "def" }), pull(7, { headSha: "new" })],
      passed: [6, 7],
      settled: [settledOn(6, "def"), settledOn(7, "old")],
    });

    await autoMergeTick(deps);

    expect(started).toEqual([7]);
  });

  it("starts at most 3 runs per repo in one tick", async () => {
    const { deps, started } = scene({
      pulls: [pull(1), pull(2), pull(3), pull(4)],
      passed: [1, 2, 3, 4],
    });

    await autoMergeTick(deps);

    expect(started).toEqual([1, 2, 3]);
  });

  it("starts #8 again on the same head once 60 minutes passed since its run failed for a reason outside it", async () => {
    const { deps, started } = scene({
      pulls: [pull(8, { headSha: "abc" })],
      passed: [8],
      settled: [settledOn(8, "abc", 60)],
      failedOutside: ["run-8"],
    });

    await autoMergeTick(deps);

    expect({ started, wait: RETRY_AFTER_MS }).toEqual({
      started: [8],
      wait: 60 * MINUTE,
    });
  });

  it("leaves #9, whose run failed for a reason outside it 59 minutes ago, without asking why it failed", async () => {
    const { deps, started, judged } = scene({
      pulls: [pull(9, { headSha: "abc" })],
      passed: [9],
      settled: [settledOn(9, "abc", 59)],
      failedOutside: ["run-9"],
    });

    await autoMergeTick(deps);

    expect({ started, judged }).toEqual({ started: [], judged: [] });
  });

  it("leaves #10, whose run 10 hours ago parked or armed it, until someone pushes", async () => {
    const { deps, started } = scene({
      pulls: [pull(10, { headSha: "abc" })],
      passed: [10],
      settled: [settledOn(10, "abc")],
    });

    await autoMergeTick(deps);

    expect(started).toEqual([]);
  });

  it("leaves #11 while a run is open for it, though its last settled run failed for a reason outside it", async () => {
    const { deps, started } = scene({
      pulls: [pull(11, { headSha: "abc" })],
      passed: [11],
      open: [`https://github.com/${REPO}/pull/11`],
      settled: [settledOn(11, "abc")],
      failedOutside: ["run-11"],
    });

    await autoMergeTick(deps);

    expect(started).toEqual([]);
  });

  it("leaves #12, due again after an outside failure, when its review no longer stands approved", async () => {
    const { deps, started } = scene({
      pulls: [pull(12, { headSha: "abc" })],
      settled: [settledOn(12, "abc")],
      failedOutside: ["run-12"],
    });

    await autoMergeTick(deps);

    expect(started).toEqual([]);
  });

  it("starts 3 of 4 pull requests due again after an outside failure in one tick", async () => {
    const numbers = [21, 22, 23, 24];
    const { deps, started } = scene({
      pulls: numbers.map((n) => pull(n, { headSha: "abc" })),
      passed: numbers,
      settled: numbers.map((n) => settledOn(n, "abc")),
      failedOutside: numbers.map((n) => `run-${n}`),
    });

    await autoMergeTick(deps);

    expect(started).toEqual([21, 22, 23]);
  });

  it("serves acme/widgets and acme/gadgets in one tick, starting 3 of the 4 reviewed pull requests of each", async () => {
    const OTHER = "acme/gadgets";
    const inOther = (number: number) =>
      pull(number, {
        repo: OTHER,
        headRepo: OTHER,
        url: `https://github.com/${OTHER}/pull/${number}`,
      });
    const { deps, startedIn } = scene({
      repos: [REPO, OTHER],
      pulls: [1, 2, 3, 4]
        .map((n) => pull(n))
        .concat([31, 32, 33, 34].map(inOther)),
      passed: [1, 2, 3, 4, 31, 32, 33, 34],
    });

    expect({ summary: await autoMergeTick(deps), startedIn }).toEqual({
      summary: "auto-merge-tick: 2 repo(s), started 6 run(s)",
      startedIn: { [REPO]: [1, 2, 3], [OTHER]: [31, 32, 33] },
    });
  });

  it("asks GitHub for the review of #14, free to take, and not of #13, whose run on this head parked it", async () => {
    const { deps, reviewAsked } = scene({
      pulls: [pull(13, { headSha: "abc" }), pull(14, { headSha: "abc" })],
      settled: [settledOn(13, "abc")],
    });

    await autoMergeTick(deps);

    expect(reviewAsked).toEqual([14]);
  });
});

describe("enabledMergeRepos", () => {
  const PAUSE = { reason: "credit", run_id: null, at: "2026-11-30T10:00:00Z" };

  it("lists acme/on, whose auto-merge loop is on, and none of the repositories where it is off, never set, or paused", () => {
    expect(
      enabledMergeRepos([
        { full_name: "acme/on", settings: { auto_merge: { enabled: true } } },
        { full_name: "acme/off", settings: { auto_merge: { enabled: false } } },
        { full_name: "acme/unset", settings: {} },
        { full_name: "acme/no-settings", settings: null },
        {
          full_name: "acme/paused",
          settings: {
            auto_merge: { enabled: true },
            loop_pauses: { merge: { ...PAUSE, until: null } },
          },
        },
      ]),
    ).toEqual(["acme/on"]);
  });

  it("lists acme/resumed, whose pause ended in 2020", () => {
    expect(
      enabledMergeRepos([
        {
          full_name: "acme/resumed",
          settings: {
            auto_merge: { enabled: true },
            loop_pauses: {
              merge: { ...PAUSE, until: "2020-01-01T00:00:00Z" },
            },
          },
        },
      ]),
    ).toEqual(["acme/resumed"]);
  });
});
