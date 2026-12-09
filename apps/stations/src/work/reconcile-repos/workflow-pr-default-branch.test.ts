import { describe, expect, it } from "vitest";
import { LORE_INGEST_WORKFLOW_PATH } from "@re-cinq/lore-shared";
import { InMemoryPulls } from "@re-cinq/lore-shared/project/pulls/pull-requests-memory.js";
import type {
  PullDraft,
  PullRef,
} from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import {
  openWorkflowPr,
  WORKFLOW_PR_BRANCH,
  type WorkflowPrDeps,
} from "./workflow-pr.js";

const REPO = "acme/develop-repo";
const UPSTREAM_DOWN = "GitHub repos.get: 502 Bad Gateway";

describe("workflow-pr default branch targeting and refusal", () => {
  it("workflow-pr opens the identity-token pull request against develop rather than main", async () => {
    const pulls = new InMemoryPulls();
    const deps: WorkflowPrDeps = {
      repo: {
        deleteBranch: async () => undefined,
        headSha: async () => "sha-main",
        defaultBranch: async () => "develop",
        branchExists: async () => true,
        createBranch: async () => {},
        readStrict: async (path) =>
          path === LORE_INGEST_WORKFLOW_PATH ? "on: push" : null,
        commitFile: async () => {},
      },
      pulls: {
        list: () => pulls.listByHead(REPO, WORKFLOW_PR_BRANCH),
        open: (branch, draft) => pulls.open(REPO, branch, draft),
      },
    };

    const opened = await openWorkflowPr(deps);

    expect(opened.baseBranch).toBe("develop");
  });

  it("openWorkflowPr rejects and opens nothing when the default branch lookup errors", async () => {
    const { opened, pulls } = recordingPulls();

    const result = await openWorkflowPr({
      repo: {
        branchExists: async () => true,
        createBranch: async () => {},
        deleteBranch: async () => undefined,
        headSha: async () => "sha-main",
        defaultBranch: () => Promise.reject(new Error(UPSTREAM_DOWN)),
        readStrict: async () => null,
        commitFile: async () => {},
      },
      pulls,
    }).then(
      () => "opened",
      (err: Error) => err.message,
    );

    expect({ result, opened }).toEqual({ result: UPSTREAM_DOWN, opened: [] });
  });
});

function recordingPulls() {
  const opened: PullDraft[] = [];

  return {
    opened,
    pulls: {
      list: () => Promise.resolve([] as PullRef[]),
      open: (_branch: string, pr: PullDraft) => {
        opened.push(pr);

        return Promise.resolve(pullRef());
      },
    },
  };
}

function pullRef(): PullRef {
  return {
    repo: REPO,
    number: 7,
    title: "t",
    branch: WORKFLOW_PR_BRANCH,
    state: "open",
    labels: [],
    url: `https://github.com/${REPO}/pull/7`,
  };
}
