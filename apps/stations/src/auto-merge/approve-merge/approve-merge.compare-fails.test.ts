import { describe, expect, it } from "vitest";
import {
  approveAndMerge,
  type Approver,
  type MergeProject,
} from "./approve-merge.js";

function project(steps: string[]): MergeProject {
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
      }),
      enableAutoMerge: async () => {
        steps.push("arm");
      },
      merge: async (number, method) => {
        steps.push(`merge:${number}:${method}`);
      },
    },
    codeOwners: async () => [],
    askCodeOwners: async () => {},
    branchBehindBy: async () => undefined,
    loopOn: async () => true,
    audit: { write: async () => {} },
  };
}

const approver: Approver = {
  login: "lore-reviewer[bot]",
  approve: async () => {},
};

describe("approveAndMerge when GitHub cannot compare the head with main", () => {
  it("merges nothing, since it cannot tell the checks ran on main's tip", async () => {
    const steps: string[] = [];
    const step = await approveAndMerge(project(steps), approver, 7);

    expect({ outcome: step.outcome, steps }).toEqual({
      outcome: "failed",
      steps: [],
    });
  });

  it("merges nothing when GitHub's compare of the head with main errors", async () => {
    const steps: string[] = [];
    const failing: MergeProject = {
      ...project(steps),
      branchBehindBy: async () => {
        throw new Error("compare: 502 Bad Gateway");
      },
    };

    await expect(approveAndMerge(failing, approver, 7)).rejects.toThrow("502");
    expect(steps).toEqual([]);
  });
});
