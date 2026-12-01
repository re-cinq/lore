import { describe, expect, it } from "vitest";
import type { Brief, Tools } from "@re-cinq/floor-station";
import { approveMergeHandle } from "./station.js";
import type { MergeProject } from "./approve-merge/approve-merge.js";

function briefFor(prUrl: unknown): Brief {
  return { needs: { pr_url: prUrl } } as unknown as Brief;
}

function refusingProject(message: string): MergeProject {
  return {
    pulls: {
      get: async () => {
        throw new Error(message);
      },
      getBranchRule: async () => ({
        requiredApprovals: 0,
        codeOwnersReview: false,
        classicProtectionReadable: true,
      }),
      enableAutoMerge: async () => {},
      merge: async () => {},
    },
    codeOwners: async () => [],
    askCodeOwners: async () => {},
    loopOn: async () => true,
    audit: { write: async () => {} },
  };
}

describe("approveMergeHandle refusals", () => {
  it("refuses a malformed pr_url without touching GitHub or emitting merge_refused", async () => {
    const emitted: unknown[] = [];
    let projectOpened = false;
    const handle = approveMergeHandle({
      project: async () => {
        projectOpened = true;

        return refusingProject("unreachable");
      },
      approver: async () => null,
      emitRefusal: async (...args) => {
        emitted.push(args);
      },
    });

    await expect(
      handle(briefFor("https://example.com/acme/widgets/pull/7"), {} as Tools),
    ).rejects.toThrow(/not a GitHub pull request url/);
    expect({ projectOpened, emitted }).toEqual({
      projectOpened: false,
      emitted: [],
    });
  });

  it("rethrows project and approver lookup failures without emitting merge_refused", async () => {
    const emitted: unknown[] = [];
    const projectFailure = approveMergeHandle({
      project: async () => {
        throw new Error("installation missing");
      },
      approver: async () => null,
      emitRefusal: async (...args) => {
        emitted.push(args);
      },
    });
    const approverFailure = approveMergeHandle({
      project: async () => refusingProject("unreachable"),
      approver: async () => {
        throw new Error("reviewer token unavailable");
      },
      emitRefusal: async (...args) => {
        emitted.push(args);
      },
    });

    await expect(
      projectFailure(
        briefFor("https://github.com/acme/widgets/pull/7"),
        {} as Tools,
      ),
    ).rejects.toThrow(new Error("installation missing"));
    await expect(
      approverFailure(
        briefFor("https://github.com/acme/widgets/pull/7"),
        {} as Tools,
      ),
    ).rejects.toThrow(new Error("reviewer token unavailable"));
    expect(emitted).toEqual([]);
  });

  it("rethrows the original refusal, not the emit error, when emitting fails", async () => {
    const handle = approveMergeHandle({
      project: async () => refusingProject("Base branch was modified"),
      approver: async () => null,
      emitRefusal: async () => {
        throw new Error("event queue unavailable");
      },
    });

    await expect(
      handle(briefFor("https://github.com/acme/widgets/pull/7"), {} as Tools),
    ).rejects.toThrow(new Error("Base branch was modified"));
  });

  it("emits merge_refused for a merge GitHub refused with 405, and still reports the refusal when emitting fails", async () => {
    const emitted: unknown[] = [];
    const project = refusingProject("unused");

    project.pulls.get = async () => ({
      state: "open",
      author: "gedaiu",
      baseBranch: "main",
    });
    project.pulls.merge = async () => {
      throw Object.assign(new Error("All comments must be resolved."), {
        status: 405,
      });
    };
    const handle = approveMergeHandle({
      project: async () => project,
      approver: async () => null,
      emitRefusal: async (...args) => {
        emitted.push(args);
        throw new Error("event queue unavailable");
      },
    });
    const reason = "GitHub refused the merge: All comments must be resolved.";

    expect({
      report: await handle(
        briefFor("https://github.com/acme/widgets/pull/7"),
        {} as Tools,
      ),
      emitted,
    }).toEqual({
      report: {
        outcome: "failed",
        produced: { merge_blocked: reason },
        error: reason,
      },
      emitted: [["acme/widgets", 7, reason]],
    });
  });
});
