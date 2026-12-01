import { describe, expect, it } from "vitest";
import type { CheckRun } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { mergeReportForRun, type MergeWaitDeps } from "./merge-readers.js";
import type { LoopRunSlice } from "./sweep-contract.js";

const RUN: LoopRunSlice = {
  id: "run-merge",
  blueprintName: "auto-merge",
  repo: "re-cinq/app",
  status: "running",
  args: { pr_number: 42 },
  graph: null,
};

const NOW = Date.parse("2026-10-23T12:00:00Z");

const check = (name: string, conclusion: string): CheckRun => ({
  id: name.length,
  name,
  status: "completed",
  conclusion,
});

function deps(over: Partial<MergeWaitDeps> = {}): MergeWaitDeps {
  return {
    listPrCommits: async () => [
      { sha: "abc", message: "fix", parents: [] } as never,
    ],
    listChecks: async () => [
      check("build", "success"),
      check("lore/code-review", "success"),
    ],
    hasCiHistory: async () => true,
    listReviewThreads: async () => [],
    countOpenReviewRuns: async () => 0,
    pullFacts: async () => ({
      createdAt: "2026-10-22T06:00:00Z",
      mergeable: true,
    }),
    minAgeHours: async () => 24,
    now: () => NOW,
    ...over,
  };
}

describe("mergeReportForRun", () => {
  it("reports success for #42, green, approved by Lore's review and opened 30 hours ago", async () => {
    expect(await mergeReportForRun(RUN, deps())).toEqual({
      outcome: "success",
      args: {},
    });
  });

  it("stays silent for a green #42 whose head was just updated with main, or is behind main and cannot be", async () => {
    for (const sync of ["updated", "held"] as const) {
      expect(
        await mergeReportForRun(RUN, deps({ syncWithBase: async () => sync })),
      ).toBeNull();
    }
  });

  it("stays silent for #42 opened 6 hours ago against the 24 hour minimum", async () => {
    expect(
      await mergeReportForRun(
        RUN,
        deps({
          pullFacts: async () => ({
            createdAt: "2026-10-23T06:00:00Z",
            mergeable: true,
          }),
        }),
      ),
    ).toBeNull();
  });

  it("stays silent for #42 while a review thread is open, and while its build is red", async () => {
    const threadOpen = deps({
      listReviewThreads: async () => [
        {
          id: "T1",
          isResolved: false,
          isOutdated: false,
          comments: [{ databaseId: 9 }],
        },
      ],
    });
    const buildRed = deps({
      listChecks: async () => [
        check("build", "failure"),
        check("lore/code-review", "success"),
      ],
    });

    expect([
      await mergeReportForRun(RUN, threadOpen),
      await mergeReportForRun(RUN, buildRed),
    ]).toEqual([null, null]);
  });

  it("stays silent for #42, which conflicts with its base, instead of sending it to a fix", async () => {
    expect(
      await mergeReportForRun(
        RUN,
        deps({
          pullFacts: async () => ({
            createdAt: "2026-10-22T06:00:00Z",
            mergeable: false,
          }),
        }),
      ),
    ).toBeNull();
  });

  it("keeps minimum age unchanged after merging main into a behind head, holding a 2 hour old PR until 24 hours and releasing a 30 hour old PR once checks and review pass on the new head", async () => {
    const young = await updatedHeadDeps("2026-10-23T10:00:00Z");
    const mature = await updatedHeadDeps("2026-10-22T06:00:00Z");

    const youngSteps = [
      await mergeReportForRun(RUN, young.at("2026-10-23T12:00:00Z")),
      await mergeReportForRun(RUN, young.at("2026-10-23T12:05:00Z")),
      await mergeReportForRun(RUN, young.at("2026-10-24T11:00:00Z")),
    ];
    const matureSteps = [
      await mergeReportForRun(RUN, mature.at("2026-10-23T12:00:00Z")),
      await mergeReportForRun(RUN, mature.at("2026-10-23T12:05:00Z")),
    ];

    expect({
      youngSteps,
      matureSteps,
      methods: [young.methods, mature.methods],
    }).toEqual({
      youngSteps: [null, null, { outcome: "success", args: {} }],
      matureSteps: [null, { outcome: "success", args: {} }],
      methods: [["MERGE"], ["MERGE"]],
    });
  });
});

async function updatedHeadDeps(createdAt: string) {
  const { mergeReads } = await import("./merge-readers.js");
  let headSha = "sha-old";
  let behindBy = 2;
  const methods: string[] = [];
  const reads = mergeReads(
    async () =>
      ({
        pulls: {
          get: async () => ({
            number: 42,
            branch: "feat/forty-two",
            baseBranch: "main",
            headSha,
            createdAt,
            mergeable: true,
          }),
          getBranchRule: async () => ({ requiredApprovals: 0 }),
          updateBranch: async (_n: number, _sha: string, method?: string) => {
            methods.push(method ?? "REBASE");
            headSha = "sha-new";
            behindBy = 0;

            return { updated: true as const };
          },
        },
        settings: {
          rawSettings: async () => ({
            auto_merge: { enabled: true, min_age_hours: 24 },
          }),
        },
        repo: { branchBehindBy: async () => behindBy },
      }) as never,
  );

  return {
    methods,
    at: (iso: string): MergeWaitDeps =>
      deps({
        ...reads,
        now: () => Date.parse(iso),
        listPrCommits: async () => [
          { sha: headSha, message: "commit", parents: [] } as never,
        ],
      }),
  };
}
