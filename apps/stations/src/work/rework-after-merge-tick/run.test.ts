import { afterEach, describe, expect, it, vi } from "vitest";

const projectFor = vi.hoisted(() => vi.fn());

vi.mock("../../outbound/project-boot.js", () => ({ projectFor }));
vi.mock("../../outbound/queues.js", () => ({
  settings: () => ({
    onboardedRepos: async () => [{ full_name: "r/x" }, { full_name: "r/y" }],
  }),
}));
vi.mock("@re-cinq/lore-shared/otel/metrics.js", () => ({
  recordReworkAfterMerge: vi.fn(),
}));

import { runReworkAfterMergeTick } from "./run.js";

describe("runReworkAfterMergeTick", () => {
  afterEach(() => vi.useRealTimers());

  it("composes one project per repository for the whole sweep, however many file listings it reads", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-23T05:00:00.000Z") });
    const mergedAt = "2026-11-22T05:00:00.000Z";

    projectFor.mockImplementation(async () => ({
      pulls: {
        listMergedSince: async () =>
          [1, 2, 3].map((number) => ({
            repo: "r/x",
            number,
            title: number === 3 ? "fix: a" : "feat: a",
            branch: `b/${number}`,
            state: "merged",
            labels: [],
            url: "",
            mergedAt,
          })),
        listFiles: async (n: number) => [`f-${n}.ts`],
      },
    }));

    await runReworkAfterMergeTick();

    expect(projectFor.mock.calls).toEqual([["r/x"], ["r/y"]]);
  });
});
