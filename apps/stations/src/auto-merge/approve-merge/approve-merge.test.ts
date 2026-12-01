import { describe, expect, it } from "vitest";
import {
  APPROVAL_BODY,
  approveAndMerge,
  NEEDS_ADMINISTRATION_READ,
  NEEDS_CODE_OWNER,
  NEEDS_REVIEWER,
  REFUSED_BY_GITHUB,
  LOOP_OFF,
  BEHIND_MAIN,
  type Approver,
  type MergeProject,
} from "./approve-merge.js";

const LORE = "lore-agent[bot]";

function scene(opts: {
  author?: string;
  requiredApprovals?: number;
  sensitive?: string[];
  state?: "open" | "closed" | "merged";
  autoMerge?: boolean;
  loopOn?: boolean;
  codeOwnersReview?: boolean;
  classicProtectionReadable?: boolean;
  behindBy?: number;
  mergeFails?: { status: number; message?: string };
}) {
  const steps: string[] = [];
  const project: MergeProject = {
    pulls: {
      get: async () => ({
        state: opts.state ?? "open",
        author: opts.author ?? "gedaiu",
        nodeId: "PR_7",
        branch: "feat/seven",
        baseBranch: "main",
        autoMerge: opts.autoMerge ?? false,
      }),
      getBranchRule: async () => ({
        requiredApprovals: opts.requiredApprovals ?? 1,
        codeOwnersReview: opts.codeOwnersReview ?? false,
        classicProtectionReadable: opts.classicProtectionReadable ?? true,
      }),
      enableAutoMerge: async (nodeId, method) => {
        steps.push(`arm:${nodeId}:${method}`);
      },
      merge: async (number, method) => {
        if (opts.mergeFails) {
          throw Object.assign(new Error(opts.mergeFails.message), {
            status: opts.mergeFails.status,
          });
        }
        steps.push(`merge:${number}:${method}`);
      },
    },
    codeOwners: async () =>
      (opts.sensitive ?? []).map((path) => ({
        path,
        owners: ["@acme/platform"],
      })),
    askCodeOwners: async (number, owned, ask) => {
      steps.push(`ask-owners:${number}:${owned.length}:${ask}`);
    },
    branchBehindBy: async () => opts.behindBy ?? 0,
    loopOn: async () => opts.loopOn ?? true,
    audit: {
      write: async (row) => {
        steps.push(`audit:${row.event_type}`);
      },
    },
  };
  const approver = (login?: string): Approver => ({
    login,
    approve: async (number, body) => {
      steps.push(`approve:${number}:${body === APPROVAL_BODY}`);
    },
  });

  return { project, approver, steps };
}

describe("approveAndMerge", () => {
  it("arms auto-merge with squash before approving a person's PR on a branch that requires an approval", async () => {
    const { project, approver, steps } = scene({ requiredApprovals: 1 });

    expect({
      step: await approveAndMerge(project, approver(LORE), 7),
      steps,
    }).toEqual({
      step: { outcome: "success", state: "armed" },
      steps: [
        "arm:PR_7:squash",
        "audit:auto_merge_armed",
        "approve:7:true",
        "audit:auto_merge_approved",
      ],
    });
  });

  it("does not arm again a PR already armed, and still approves it", async () => {
    const { project, approver, steps } = scene({ autoMerge: true });

    await approveAndMerge(project, approver(LORE), 7);

    expect(steps).toEqual(["approve:7:true", "audit:auto_merge_approved"]);
  });

  it("approves and squash-merges a PR on a branch with no approval rule", async () => {
    const { project, approver, steps } = scene({ requiredApprovals: 0 });

    expect({
      step: await approveAndMerge(project, approver(LORE), 7),
      steps,
    }).toEqual({
      step: { outcome: "success", state: "merged" },
      steps: ["approve:7:true", "merge:7:squash", "audit:auto_merge_merged"],
    });
  });

  it("reports GitHub's refusal to merge, such as a rule that wants every comment resolved, as the pull request's own block", async () => {
    const { project, approver } = scene({
      requiredApprovals: 0,
      mergeFails: { status: 405, message: "All comments must be resolved." },
    });

    expect(await approveAndMerge(project, approver(LORE), 7)).toEqual({
      outcome: "failed",
      reason: `${REFUSED_BY_GITHUB}: All comments must be resolved.`,
    });
  });

  it("reports a 409 from the merge as a refusal, naming the status when GitHub gave no message", async () => {
    const { project, approver } = scene({
      requiredApprovals: 0,
      mergeFails: { status: 409, message: "" },
    });

    expect(await approveAndMerge(project, approver(LORE), 7)).toEqual({
      outcome: "failed",
      reason: `${REFUSED_BY_GITHUB}: 409`,
    });
  });

  it("lets a merge that failed at GitHub's end, such as a 502, fail the step with no refusal named", async () => {
    const { project, approver } = scene({
      requiredApprovals: 0,
      mergeFails: { status: 502, message: "Bad Gateway" },
    });

    await expect(approveAndMerge(project, approver(LORE), 7)).rejects.toThrow(
      "Bad Gateway",
    );
  });

  it("parks a PR on an unprotected branch that changes a CODEOWNERS path, merging nothing and asking its code owners", async () => {
    const { project, approver, steps } = scene({
      requiredApprovals: 0,
      sensitive: [".github/workflows/ci.yml"],
    });

    expect({
      step: await approveAndMerge(project, approver(LORE), 7),
      steps,
    }).toEqual({
      step: { outcome: "failed", reason: NEEDS_CODE_OWNER },
      steps: ["ask-owners:7:1:approve and merge"],
    });
  });

  it("parks Lore's own PR when only Lore's App can approve, and approves it as lore-reviewer when that App is installed", async () => {
    const own = scene({ author: LORE });
    const reviewer = scene({ author: LORE });

    expect([
      await approveAndMerge(own.project, own.approver(LORE), 7),
      await approveAndMerge(reviewer.project, reviewer.approver(), 7),
    ]).toEqual([
      { outcome: "failed", reason: NEEDS_REVIEWER },
      { outcome: "success", state: "armed" },
    ]);
  });

  it("merges Lore's own PR on a branch with no approval rule without approving it, when only Lore's App is there", async () => {
    const { project, approver, steps } = scene({
      author: LORE,
      requiredApprovals: 0,
    });

    expect({
      step: await approveAndMerge(project, approver(LORE), 7),
      steps,
    }).toEqual({
      step: { outcome: "success", state: "merged" },
      steps: ["merge:7:squash", "audit:auto_merge_merged"],
    });
  });

  it("approves, arms and merges nothing for a PR whose head is behind main, whose green checks ran on an old base", async () => {
    const { project, approver, steps } = scene({ behindBy: 3 });

    expect({
      step: await approveAndMerge(project, approver(LORE), 7),
      steps,
    }).toEqual({ step: { outcome: "failed", reason: BEHIND_MAIN }, steps: [] });
  });

  it("approves and merges nothing once the loop was switched off while the run waited", async () => {
    const { project, approver, steps } = scene({ loopOn: false });

    expect({
      step: await approveAndMerge(project, approver(LORE), 7),
      steps,
    }).toEqual({ step: { outcome: "failed", reason: LOOP_OFF }, steps: [] });
  });

  it("audits lore-reviewer's approval of Lore's own PR as lore_reviewer_approved, the row the merged-without-a-click KPI counts", async () => {
    const { project, approver, steps } = scene({ author: LORE });

    await approveAndMerge(project, approver(), 7);

    expect(steps).toContain("audit:lore_reviewer_approved");
  });

  it("answers success for a PR that merged meanwhile, and fails one that was closed", async () => {
    const merged = scene({ state: "merged" });
    const closed = scene({ state: "closed" });

    expect([
      await approveAndMerge(merged.project, merged.approver(LORE), 7),
      await approveAndMerge(closed.project, closed.approver(LORE), 7),
    ]).toEqual([
      { outcome: "success", state: "merged" },
      { outcome: "failed", reason: "the pull request is closed" },
    ]);
  });

  it("arms, approves and asks the code owners of a PR that changes an owned path on a branch whose rule wants a code owner's review, and asks nobody without one, since lore's approve step refused 17 times over the weekend of 2026-10-23", async () => {
    const owned = scene({
      codeOwnersReview: true,
      sensitive: ["infra/main.tf"],
    });
    const unowned = scene({ codeOwnersReview: true });

    await approveAndMerge(owned.project, owned.approver(LORE), 7);
    await approveAndMerge(unowned.project, unowned.approver(LORE), 7);

    expect([owned.steps.at(-1), unowned.steps.at(-1)]).toEqual([
      "ask-owners:7:1:approve",
      "audit:auto_merge_approved",
    ]);
  });

  it("refuses to direct-merge when classic protection answered 403 and no ruleset asks for an approval", async () => {
    const { project, approver, steps } = scene({
      requiredApprovals: 0,
      classicProtectionReadable: false,
    });

    expect({
      step: await approveAndMerge(project, approver(LORE), 7),
      steps,
    }).toEqual({
      step: { outcome: "failed", reason: NEEDS_ADMINISTRATION_READ },
      steps: [],
    });
  });

  it("does not refuse a PR as behind main when the project offers no branch comparison or the pull carries no branch", async () => {
    const { project, approver } = scene({ behindBy: 3 });
    const withoutCompare: MergeProject = {
      ...project,
      branchBehindBy: undefined,
    };
    const withoutBranch: MergeProject = {
      ...project,
      pulls: {
        ...project.pulls,
        get: async () => ({
          state: "open",
          author: "gedaiu",
          nodeId: "PR_7",
          baseBranch: "main",
          autoMerge: false,
        }),
      },
    };

    expect([
      await approveAndMerge(withoutCompare, approver(LORE), 7),
      await approveAndMerge(withoutBranch, approver(LORE), 7),
    ]).toEqual([
      { outcome: "success", state: "armed" },
      { outcome: "success", state: "armed" },
    ]);
  });
});
