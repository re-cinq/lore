import { describe, expect, it } from "vitest";
import { InMemoryAudit } from "@re-cinq/lore-shared/project/audit/audit-memory.js";
import { Audit } from "@re-cinq/lore-shared/project/audit/audit.js";
import { InMemoryPrBlockedReasons } from "@re-cinq/lore-shared/project/pr-blocked-reasons/pr-blocked-reasons-memory.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { InMemoryCommentThread } from "./comment-thread-memory.js";
import { runBlockedReason, type BlockedReasonDeps } from "./station.js";

const REPO = "re-cinq/develop-app";
const LORE = "lore-app[bot]";

describe("blocked-reason on a repository whose default branch is not main", () => {
  it("reads the branch rule for the repository's default branch develop when baseBranch is absent", async () => {
    const queriedBranches: string[] = [];
    const reasons = new InMemoryPrBlockedReasons();
    const deps = createDeps(reasons, queriedBranches, {
      defaultBranch: "develop",
    });

    await runBlockedReason(
      {
        name: "github.pull_request.opened",
        params: { repo: REPO, pr_number: 7 },
      },
      deps,
    );

    expect({
      queriedBranches,
      current: await reasons.current(REPO, 7),
    }).toEqual({
      queriedBranches: ["develop"],
      current: { reason: "needs_approval", detail: null },
    });
  });

  it("reads the branch rule for release, not the default branch develop, when the pull request's baseBranch is release", async () => {
    const queriedBranches: string[] = [];
    const reasons = new InMemoryPrBlockedReasons();
    const deps = createDeps(reasons, queriedBranches, {
      baseBranch: "release",
      defaultBranch: "develop",
    });

    await runBlockedReason(
      {
        name: "github.pull_request.opened",
        params: { repo: REPO, pr_number: 7 },
      },
      deps,
    );

    expect(queriedBranches).toEqual(["release"]);
  });

  it("reads the branch rule for main when neither the pull request nor the repository names a branch", async () => {
    const queriedBranches: string[] = [];
    const reasons = new InMemoryPrBlockedReasons();
    const deps = createDeps(reasons, queriedBranches, {});

    await runBlockedReason(
      {
        name: "github.pull_request.opened",
        params: { repo: REPO, pr_number: 7 },
      },
      deps,
    );

    expect(queriedBranches).toEqual(["main"]);
  });
});

interface Branches {
  baseBranch?: string;
  defaultBranch?: string;
}

function createDeps(
  reasons: InMemoryPrBlockedReasons,
  queriedBranches: string[],
  { baseBranch, defaultBranch }: Branches,
): BlockedReasonDeps {
  const pull: PullRef = {
    repo: REPO,
    number: 7,
    title: "PR 7",
    branch: "lore/7",
    state: "open",
    labels: [],
    url: `https://github.com/${REPO}/pull/7`,
    author: LORE,
    headSha: "sha7",
    baseBranch,
  };
  const thread = new InMemoryCommentThread();
  const audit = new InMemoryAudit();

  return {
    appLogin: async () => LORE,
    reasons,
    project: async (repo) => ({
      pulls: {
        get: async (number) => (number === 7 ? pull : null),
        list: async () => [pull],
        getMergeability: async () => ({ mergeable: true, state: "clean" }),
        getBranchRule: async (branch) => {
          queriedBranches.push(branch);

          return {
            requiredApprovals: branch === "develop" ? 1 : 0,
            codeOwnersReview: false,
            requiredChecks: [],
          };
        },
        listChecks: async () => [],
        ciConclusion: async () => "success",
        listReviews: async () => [],
        listFiles: async () => [],
      },
      repo: {
        read: async () => null,
        ...(defaultBranch && { defaultBranch: async () => defaultBranch }),
      },
      issues: thread,
      audit: new Audit(repo, audit),
      taskIssue: async () => null,
      autoMergeOn: async () => false,
    }),
  };
}
