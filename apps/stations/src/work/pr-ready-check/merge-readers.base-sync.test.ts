import { describe, expect, it, vi } from "vitest";
import { mergeReads } from "./merge-readers.js";

const recorded = vi.hoisted(() => [] as unknown[]);

vi.mock("../../outbound/queues.js", () => ({
  pipeline: () => ({
    prBlockedReasons: {
      record: async (...args: unknown[]) => {
        recorded.push(args);
      },
    },
  }),
}));

function world(opts: { behindBy: number | undefined; headRepo?: string }) {
  const updates: string[] = [];
  const project = {
    pulls: {
      get: async () => ({
        number: 42,
        branch: "feat/forty-two",
        baseBranch: "main",
        headSha: "sha-old",
        headRepo: opts.headRepo,
      }),
      getBranchRule: async () => ({
        requiredApprovals: 0,
        codeOwnersReview: false,
        requiredChecks: [],
        classicProtectionReadable: true,
      }),
      updateBranch: async (_n: number, _sha: string, method?: string) => {
        updates.push(method ?? "REBASE");

        return { updated: true as const };
      },
    },
    settings: { rawSettings: async () => ({}) },
    repo: { branchBehindBy: async () => opts.behindBy },
  };

  return { reads: mergeReads(async () => project as never), updates };
}

describe("mergeReads syncWithBase refusals", () => {
  it("does not call a pull request current when GitHub cannot compare its head with main", async () => {
    const { reads } = world({ behindBy: undefined });

    expect(await reads.syncWithBase?.("re-cinq/app", 42, "sha-old")).not.toBe(
      "current",
    );
  });

  it("holds a behind-main pull request from a fork without pushing to its head", async () => {
    recorded.length = 0;
    const { reads, updates } = world({ behindBy: 3, headRepo: "someone/app" });

    expect({
      sync: await reads.syncWithBase?.("re-cinq/app", 42, "sha-old"),
      updates,
      recorded,
    }).toEqual({
      sync: "held",
      updates: [],
      recorded: [
        ["re-cinq/app", 42, { reason: "base_behind", detail: "main" }],
      ],
    });
  });
});

describe("mergeReads syncWithBase when GitHub refuses the update", () => {
  it("holds a same-repo behind-main pull request whose update-branch GitHub refuses, and records the hold", async () => {
    recorded.length = 0;
    const project = {
      pulls: {
        get: async () => ({
          number: 42,
          branch: "feat/forty-two",
          baseBranch: "main",
          headSha: "sha-old",
        }),
        getBranchRule: async () => ({ requiredApprovals: 0 }),
        updateBranch: async () => ({
          updated: false as const,
          reason: "expected head sha moved",
        }),
      },
      settings: { rawSettings: async () => ({}) },
      repo: { branchBehindBy: async () => 2 },
    };
    const refusing = mergeReads(async () => project as never);

    expect({
      sync: await refusing.syncWithBase?.("re-cinq/app", 42, "sha-old"),
      recorded,
    }).toEqual({
      sync: "held",
      recorded: [
        ["re-cinq/app", 42, { reason: "base_behind", detail: "main" }],
      ],
    });
  });
});

describe("mergeReads syncWithBase when the base requires up-to-date branches", () => {
  it("calls a behind pull request current and neither updates its branch nor records a hold, since GitHub itself blocks merging on an old base", async () => {
    recorded.length = 0;
    const updates: string[] = [];
    const project = {
      pulls: {
        get: async () => ({
          number: 42,
          branch: "feat/forty-two",
          baseBranch: "main",
          headSha: "abc",
        }),
        getBranchRule: async () => ({
          requiredApprovals: 0,
          requiresUpToDate: true,
        }),
        updateBranch: async (_n: number, _sha: string, method?: string) => {
          updates.push(method ?? "REBASE");

          return { updated: true as const };
        },
      },
      settings: { rawSettings: async () => ({}) },
      repo: { branchBehindBy: async () => 4 },
    };
    const reads = mergeReads(async () => project as never);

    expect({
      sync: await reads.syncWithBase?.("re-cinq/app", 42, "abc"),
      updates,
      recorded,
    }).toEqual({
      sync: "current",
      updates: [],
      recorded: [],
    });
  });
});
