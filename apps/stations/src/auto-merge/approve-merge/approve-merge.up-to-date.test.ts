import { describe, expect, it } from "vitest";
import {
  approveAndMerge,
  type Approver,
  type MergeProject,
} from "./approve-merge.js";

function upToDateProject(steps: string[]): MergeProject {
  return {
    pulls: {
      get: async () => ({
        state: "open",
        author: "gedaiu",
        nodeId: "PR_7",
        branch: "feat/seven",
        baseBranch: "main",
        autoMerge: false,
      }),
      getBranchRule: async () => ({
        requiredApprovals: 0,
        codeOwnersReview: false,
        classicProtectionReadable: true,
        requiresUpToDate: true,
      }),
      enableAutoMerge: async () => {},
      merge: async (number, method) => {
        steps.push(`merge:${number}:${method}`);
      },
    },
    codeOwners: async () => [],
    askCodeOwners: async () => {},
    branchBehindBy: async () => 2,
    loopOn: async () => true,
    audit: { write: async () => {} },
  };
}

const approver: Approver = {
  login: "lore-reviewer[bot]",
  approve: async () => {},
};

describe("approveAndMerge on a repository whose branch rule requires up-to-date branches", () => {
  it("merges a behind PR as today, because GitHub itself refuses to merge it on an old base", async () => {
    const steps: string[] = [];

    expect({
      step: await approveAndMerge(upToDateProject(steps), approver, 7),
      steps,
    }).toEqual({
      step: { outcome: "success", state: "merged" },
      steps: ["merge:7:squash"],
    });
  });
});
