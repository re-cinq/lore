import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { describe, expect, it } from "vitest";
import type {
  CheckRun,
  ReviewThread,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import {
  mergeReads,
  mergeReportForRun,
  type MergeWaitDeps,
  type PullFacts,
} from "./merge-readers.js";
import type { LoopRunSlice } from "./sweep-contract.js";

const RUN: LoopRunSlice = {
  id: "run-merge",
  blueprintName: "auto-merge",
  repo: "re-cinq/bowman-ui",
  status: "running",
  args: { pr_number: 423 },
  graph: null,
};

const check = (name: string): CheckRun => ({
  id: name.length,
  name,
  status: "completed",
  conclusion: "success",
});

const UNRESOLVED_OUTDATED: ReviewThread = {
  id: "T1",
  isResolved: false,
  isOutdated: true,
  comments: [{ databaseId: 9 }],
};

function deps(rule: Pick<PullFacts, "countsOutdatedThreads">): MergeWaitDeps {
  return {
    listPrCommits: async () => [
      { sha: "0a88293", message: "fix", parents: [] } as never,
    ],
    listChecks: async () => [check("build"), check("lore/code-review")],
    hasCiHistory: async () => true,
    listReviewThreads: async () => [UNRESOLVED_OUTDATED],
    countOpenReviewRuns: async () => 0,
    pullFacts: async () => ({
      createdAt: "2026-11-16T12:42:04Z",
      mergeable: true,
      ...rule,
    }),
    minAgeHours: async () => 24,
    now: () => Date.parse("2026-11-30T15:45:00Z"),
  };
}

function reads(rule: Record<string, unknown>, baseBranch?: string) {
  const asked: string[] = [];
  const merge = mergeReads(
    async () =>
      ({
        pulls: {
          get: async () => ({
            number: 423,
            baseBranch,
            createdAt: "2026-11-16T12:42:04Z",
            mergeable: true,
          }),
          getBranchRule: async (branch: string) => {
            asked.push(branch);

            enforceTrue(!rule.fails, Error, "rulesets answered 502");

            return { requiredApprovals: 0, ...rule };
          },
        },
        repo: { branchBehindBy: async () => 2 },
      }) as never,
  );

  return {
    asked,
    facts: (number = 423) => merge.pullFacts("re-cinq/bowman-ui", number),
    sync: () => merge.syncWithBase?.("re-cinq/bowman-ui", 423, "0a88293"),
  };
}

describe("the auto-merge wait and outdated review threads", () => {
  it("holds #423 on an unresolved outdated thread where its base wants every conversation resolved, and lets it through where no rule does", async () => {
    expect([
      await mergeReportForRun(RUN, deps({ countsOutdatedThreads: true })),
      await mergeReportForRun(RUN, deps({ countsOutdatedThreads: false })),
    ]).toEqual([null, { outcome: "success", args: {} }]);
  });

  it("counts outdated threads for #423 when the rule of its base branch requires conversation resolution", async () => {
    const strict = reads({ requiresConversationResolution: true }, "main");
    const loose = reads({}, "main");

    expect({
      strict: (await strict.facts()).countsOutdatedThreads,
      loose: (await loose.facts()).countsOutdatedThreads,
      asked: strict.asked,
    }).toEqual({ strict: true, loose: false, asked: ["main"] });
  });

  it("reads the rule of main once for #423, #424 and the check whether #423 is behind, since the rule belongs to the branch", async () => {
    const shared = reads(
      { requiresConversationResolution: true, requiresUpToDate: true },
      "main",
    );

    await shared.facts(423);
    await shared.facts(424);
    await shared.sync();

    expect(shared.asked).toEqual(["main"]);
  });

  it("keeps #423's age and mergeability and counts no outdated thread when the rule of its base cannot be read", async () => {
    const broken = reads({ fails: true }, "main");

    expect(await broken.facts()).toEqual({
      createdAt: "2026-11-16T12:42:04Z",
      mergeable: true,
      countsOutdatedThreads: false,
    });
  });

  it("reads no branch rule for a pull request whose base branch GitHub did not name", async () => {
    const unnamed = reads({ requiresConversationResolution: true });

    expect({
      counts: (await unnamed.facts()).countsOutdatedThreads,
      asked: unnamed.asked,
    }).toEqual({ counts: false, asked: [] });
  });
});
