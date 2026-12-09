import { describe, expect, it } from "vitest";
import {
  BranchExistsError,
  type CreateBranchOptions,
} from "@re-cinq/lore-shared/project/lib/github-port.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { settleWorkflowPr, WORKFLOW_PR_BRANCH } from "./workflow-pr.js";

type Step = "cut" | "commit" | "list" | "open" | "delete";

function repository(
  failing: Partial<Record<Step, string[]>>,
  failedCutLeaves?: string,
) {
  const branches = new Map([["main", "sha-main"]]);
  const did: string[] = [];
  const opened: PullRef[] = [];
  const attempt = async (step: Step) => {
    const refusal = failing[step]?.shift();

    enforceTrue(!refusal, Error, String(refusal));
    did.push(step);
  };
  const leave = (branch: string, head?: string) =>
    void (head && branches.set(branch, head));
  const deps = {
    repo: {
      defaultBranch: async () => "main",
      headSha: async (branch: string) => {
        const head = branches.get(branch);

        enforceTrue(head, Error, "Not Found");

        return head;
      },
      readStrict: async () => null,
      branchExists: async (branch: string) => branches.has(branch),
      createBranch: async (
        branch: string,
        _base?: string,
        options?: CreateBranchOptions,
      ) => {
        enforceTrue(
          !(options?.keepExisting && branches.has(branch)),
          BranchExistsError,
          branch,
        );
        const refusal = failing.cut?.shift();

        leave(branch, refusal ? failedCutLeaves : headOf(options));
        enforceTrue(!refusal, Error, String(refusal));
        did.push("cut");
      },
      commitFile: () => attempt("commit"),
      deleteBranch: async (branch: string) => {
        await attempt("delete");
        branches.delete(branch);
      },
    },
    pulls: {
      list: async () => {
        await attempt("list");

        return opened;
      },
      listByHead: async () => opened,
      open: async (branch: string) => {
        await attempt("open");
        opened.push({ number: 9, branch, state: "open" } as PullRef);

        return opened[0];
      },
      close: async () => undefined,
    },
    context: { mode: "token" as const, movesOn: false },
    appLogin: async () => "lore-app[bot]",
  };

  return { deps, did, opened, has: () => branches.has(WORKFLOW_PR_BRANCH) };
}

describe("settleWorkflowPr and a run that fails after it cut the branch", () => {
  it("deletes the branch it cut when the commit, the pull request listing or the opening of the pull request after it fails, throws that failure, and cuts and opens normally on the next pass", async () => {
    const passes = (["commit", "list", "open"] as const).map(async (step) => {
      const { deps, opened, has } = repository({ [step]: ["GitHub 502"] });
      const first = await settleWorkflowPr(deps).catch(String);
      const left = has();

      await settleWorkflowPr(deps);

      return { first, left, opened: opened.length, branch: has() };
    });

    expect(await Promise.all(passes)).toEqual(
      Array(3).fill({
        first: "Error: GitHub 502",
        left: false,
        opened: 1,
        branch: true,
      }),
    );
  });

  it("throws both failures, the commit's first, when the branch it cut cannot be deleted either, and deletes no branch it did not cut", async () => {
    const stranded = repository({
      commit: ["GitHub 502"],
      delete: ["delete refused"],
    });
    const foreign = repository({});

    await foreign.deps.repo.createBranch(WORKFLOW_PR_BRANCH);

    await expect(settleWorkflowPr(stranded.deps)).rejects.toThrow(
      `GitHub 502; and the branch ${WORKFLOW_PR_BRANCH}, which this run created, could not be deleted (Error: delete refused), so the next pass finds it and leaves it alone: delete it by hand`,
    );
    await expect(settleWorkflowPr(foreign.deps)).rejects.toThrow(
      "it is left alone",
    );
    expect(foreign.did).toEqual(["cut"]);
  });

  it("deletes the branch when its create reached GitHub and the answer was lost, throws the create's failure, and cuts and opens normally on the next pass", async () => {
    const lost = repository({ cut: ["socket hang up"] }, "sha-main");
    const first = await settleWorkflowPr(lost.deps).catch(String);
    const left = lost.has();

    await settleWorkflowPr(lost.deps);

    expect({ first, left, did: lost.did }).toEqual({
      first: "Error: socket hang up",
      left: false,
      did: ["delete", "cut", "commit", "list", "open"],
    });
  });

  it("deletes nothing after a create that failed and left no branch, or left the branch at another commit than the one the run cut from", async () => {
    const none = repository({ cut: ["socket hang up"] });
    const other = repository({ cut: ["socket hang up"] }, "sha-somebody");
    const failures = [
      await settleWorkflowPr(none.deps).catch(String),
      await settleWorkflowPr(other.deps).catch(String),
    ];

    expect({ failures, did: [none.did, other.did], kept: other.has() }).toEqual(
      {
        failures: ["Error: socket hang up", "Error: socket hang up"],
        did: [[], []],
        kept: true,
      },
    );
  });
});

function headOf(options?: CreateBranchOptions): string {
  return options?.baseSha ?? "sha-foreign";
}
