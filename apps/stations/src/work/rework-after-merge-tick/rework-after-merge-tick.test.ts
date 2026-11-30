import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";

const record = vi.hoisted(() => vi.fn());

vi.mock("@re-cinq/lore-shared/otel/metrics.js", () => ({
  recordReworkAfterMerge: record,
}));

import { reworkAfterMergeTick } from "./rework-after-merge-tick.js";

const NOW = new Date("2026-11-23T04:00:00.000Z");
const DAY = 86_400_000;

function pull(number: number, title: string, mergedAt: string): PullRef {
  return {
    repo: "r/x",
    number,
    title,
    branch: `b/${number}`,
    state: "merged",
    labels: [],
    url: "",
    mergedAt,
  };
}

function run(pulls: PullRef[], files: Record<number, string[]>) {
  return reworkAfterMergeTick({
    repos: async () => ["r/x"],
    listMergedSince: async () => pulls,
    listFiles: async (_repo, n) => files[n] ?? [],
    now: () => NOW,
  });
}

describe("reworkAfterMergeTick", () => {
  beforeEach(() => record.mockClear());

  it("counts a multi-file fix once and treats exactly 14 days as inside, 15 as outside", async () => {
    const fixAt = new Date(NOW.getTime() - 1 * DAY);
    const inside = new Date(fixAt.getTime() - 14 * DAY).toISOString();
    const outside = new Date(fixAt.getTime() - 15 * DAY).toISOString();

    await run(
      [
        pull(1, "feat: a", inside),
        pull(2, "feat: b", outside),
        pull(3, "fix: both", fixAt.toISOString()),
      ],
      { 1: ["a.ts", "c.ts"], 2: ["b.ts"], 3: ["a.ts", "c.ts", "b.ts"] },
    );
    expect(record.mock.calls).toEqual([["r/x"]]);
  });

  it("records nothing for a repo without merged PRs", async () => {
    expect(await run([], {})).toContain("0");
    expect(record).not.toHaveBeenCalled();
  });
  it("rejects and records nothing when listing merged pull requests fails", async () => {
    const tick = reworkAfterMergeTick({
      repos: async () => ["r/x"],
      listMergedSince: async () => {
        throw new Error("github 502");
      },
      listFiles: async () => ["a.ts"],
      now: () => NOW,
    });

    await expect(tick).rejects.toThrow("github 502");
    expect(record).not.toHaveBeenCalled();
  });

  it("rejects and records nothing when listing a prior change's files fails", async () => {
    const fixAt = new Date(NOW.getTime() - 1 * DAY).toISOString();
    const priorAt = new Date(NOW.getTime() - 3 * DAY).toISOString();
    const tick = reworkAfterMergeTick({
      repos: async () => ["r/x"],
      listMergedSince: async () => [
        pull(1, "feat: a", priorAt),
        pull(2, "fix: a", fixAt),
      ],
      listFiles: async (_repo, n) => {
        enforceTrue(n !== 1, Error, "files timed out");

        return ["a.ts"];
      },
      now: () => NOW,
    });

    await expect(tick).rejects.toThrow("files timed out");
    expect(record).not.toHaveBeenCalled();
  });

  it("records nothing when the upstream answers a mergedAt that is not a date", async () => {
    await run(
      [pull(1, "feat: a", "not-a-date"), pull(2, "fix: a", "not-a-date")],
      { 1: ["a.ts"], 2: ["a.ts"] },
    );

    expect(record).not.toHaveBeenCalled();
  });

  it("ignores pulls with no mergedAt, both as fix and as earlier change", async () => {
    const fixAt = new Date(NOW.getTime() - 1 * DAY).toISOString();
    const { mergedAt: _unmerged, ...openPrior } = pull(1, "feat: a", fixAt);
    const { mergedAt: _unmergedFix, ...openFix } = pull(2, "fix: a", fixAt);

    await run([openPrior, pull(3, "fix: b", fixAt), openFix], {
      1: ["a.ts"],
      2: ["a.ts"],
      3: ["a.ts"],
    });

    expect(record).not.toHaveBeenCalled();
  });

  it("does not count a fix merged more than 7 days before the sweep, but counts one merged exactly 7 days before", async () => {
    const priorAt = new Date(NOW.getTime() - 12 * DAY).toISOString();
    const oldFixAt = new Date(NOW.getTime() - 8 * DAY).toISOString();
    const edgeFixAt = new Date(NOW.getTime() - 7 * DAY).toISOString();

    await run(
      [
        pull(1, "feat: a", priorAt),
        pull(2, "fix: old", oldFixAt),
        pull(3, "fix: edge", edgeFixAt),
      ],
      { 1: ["a.ts"], 2: ["a.ts"], 3: ["a.ts"] },
    );

    expect(record.mock.calls).toEqual([["r/x"]]);
  });

  it("recognises a fix by plain or scoped title, branch prefix, or fix/bug label, and ignores a non-fix change", async () => {
    const priorAt = new Date(NOW.getTime() - 3 * DAY).toISOString();
    const fixAt = new Date(NOW.getTime() - 1 * DAY).toISOString();

    await run(
      [
        pull(1, "feat: a", priorAt),
        pull(2, "Fix race in router", fixAt),
        pull(3, "FIX(api): change a", fixAt),
        { ...pull(4, "change b", fixAt), branch: "fix/b" },
        { ...pull(5, "change c", fixAt), labels: ["fix"] },
        { ...pull(6, "change d", fixAt), labels: ["bug"] },
        pull(7, "feat: prefix fixture", fixAt),
        pull(8, "fixture: seed helper", fixAt),
      ],
      {
        1: ["a.ts"],
        2: ["a.ts"],
        3: ["a.ts"],
        4: ["a.ts"],
        5: ["a.ts"],
        6: ["a.ts"],
        7: ["a.ts"],
        8: ["a.ts"],
      },
    );

    expect(record.mock.calls).toEqual([
      ["r/x"],
      ["r/x"],
      ["r/x"],
      ["r/x"],
      ["r/x"],
    ]);
  });

  it("does not count a fix when the overlapping change merged after it", async () => {
    const fixAt = new Date(NOW.getTime() - 3 * DAY).toISOString();
    const laterAt = new Date(NOW.getTime() - 1 * DAY).toISOString();

    await run([pull(1, "fix: a", fixAt), pull(2, "feat: a", laterAt)], {
      1: ["a.ts"],
      2: ["a.ts"],
    });

    expect(record).not.toHaveBeenCalled();
  });

  it("returns how many fixes it recorded across repositories", async () => {
    const priorAt = new Date(NOW.getTime() - 3 * DAY).toISOString();
    const fixAt = new Date(NOW.getTime() - 1 * DAY).toISOString();
    const files: Record<number, string[]> = { 1: ["a.ts"], 2: ["a.ts"] };
    const summary = await reworkAfterMergeTick({
      repos: async () => ["r/x", "r/y"],
      listMergedSince: async (repo) => [
        { ...pull(1, "feat: a", priorAt), repo },
        { ...pull(2, "fix: a", fixAt), repo },
      ],
      listFiles: async (_repo, n) => files[n] ?? [],
      now: () => NOW,
    });

    expect(summary).toBe("rework-after-merge: 2 fix(es) recorded");
    expect(record.mock.calls).toEqual([["r/x"], ["r/y"]]);
  });

  it("records nothing when a later repository fails after an earlier one found a rework fix", async () => {
    const priorAt = new Date(NOW.getTime() - 3 * DAY).toISOString();
    const fixAt = new Date(NOW.getTime() - 1 * DAY).toISOString();
    const tick = reworkAfterMergeTick({
      repos: async () => ["r/x", "r/y"],
      listMergedSince: async (repo) => {
        enforceTrue(repo === "r/x", Error, "r/y unreachable");

        return [pull(1, "feat: a", priorAt), pull(2, "fix: a", fixAt)];
      },
      listFiles: async () => ["a.ts"],
      now: () => NOW,
    });

    await expect(tick).rejects.toThrow("r/y unreachable");
    expect(record).not.toHaveBeenCalled();
  });

  it("lists each pull request's files once per sweep, however many fixes share it as an earlier change", async () => {
    const priorAt = new Date(NOW.getTime() - 3 * DAY).toISOString();
    const fixAt = new Date(NOW.getTime() - 1 * DAY).toISOString();
    const listFiles = vi.fn(async (_repo: string, n: number) =>
      n < 3 ? [`prior-${n}.ts`] : ["z.ts"],
    );

    await reworkAfterMergeTick({
      repos: async () => ["r/x"],
      listMergedSince: async () => [
        pull(1, "feat: a", priorAt),
        pull(2, "feat: b", priorAt),
        pull(3, "fix: c", fixAt),
        pull(4, "fix: d", fixAt),
        pull(5, "fix: e", fixAt),
      ],
      listFiles,
      now: () => NOW,
    });

    expect(listFiles.mock.calls.map(([, n]) => n).sort()).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });
});
