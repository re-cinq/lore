import { describe, expect, it } from "vitest";
import type { Brief, Tools } from "@re-cinq/floor-station";
import { failedOutsidePull } from "@re-cinq/lore-shared/loops/merge-outside-failure.js";
import { approveMergeHandle } from "../station.js";
import type { MergeProject } from "./approve-merge.js";

function project(opts: {
  classicProtectionReadable: boolean;
  owned: string[];
}): MergeProject {
  return {
    pulls: {
      get: async () => ({
        state: "open",
        author: "gedaiu",
        baseBranch: "main",
      }),
      getBranchRule: async () => ({
        requiredApprovals: 0,
        codeOwnersReview: false,
        classicProtectionReadable: opts.classicProtectionReadable,
      }),
      enableAutoMerge: async () => {},
      merge: async () => {},
    },
    codeOwners: async () =>
      opts.owned.map((path) => ({ path, owners: ["@acme/platform"] })),
    askCodeOwners: async () => {},
    loopOn: async () => true,
    audit: { write: async () => {} },
  };
}

async function approveReport(mergeProject: MergeProject) {
  const handle = approveMergeHandle({
    project: async () => mergeProject,
    approver: async () => null,
  });
  const brief = {
    needs: { pr_url: "https://github.com/acme/widgets/pull/7" },
  } as unknown as Brief;

  return handle(brief, {} as Tools);
}

describe("the approve station's report", () => {
  it("is an outside failure when classic branch protection cannot be read", async () => {
    const report = await approveReport(
      project({ classicProtectionReadable: false, owned: [] }),
    );

    expect(failedOutsidePull([{ iteration: 1, report }])).toBe(true);
  });

  it("is not an outside failure when the pull request changes a code owner's path", async () => {
    const report = await approveReport(
      project({ classicProtectionReadable: true, owned: ["infra/main.tf"] }),
    );

    expect(failedOutsidePull([{ iteration: 1, report }])).toBe(false);
  });
});
