import type { Octokit } from "octokit";
import { describe, expect, it } from "vitest";
import { BranchExistsError, BranchMovedError } from "./github-port.js";
import {
  createBranch,
  createNewBranch,
  deleteBranch,
  recreateBranchAt,
} from "./platform-github-branch-create.js";

interface Answer {
  status: number;
  message: string;
}

const EXISTS: Answer = { status: 422, message: "Reference already exists" };
const MISSING: Answer = { status: 422, message: "Reference does not exist" };

function scene(creates: Answer[], deleteAnswer?: Answer, branchHead = "") {
  const calls: string[] = [];
  const pending = [...creates];
  const git = {
    getRef: async ({ ref }: { ref: string }) => ({
      data: { object: { sha: ref === "heads/main" ? "base-sha" : branchHead } },
    }),
    createRef: async ({ ref, sha }: { ref: string; sha: string }) => {
      calls.push(`create:${ref}@${sha}`);
      const answer = pending.shift();

      if (answer) {
        throw refused(answer);
      }
    },
    deleteRef: async ({ ref }: { ref: string }) => {
      calls.push(`delete:${ref}`);

      if (deleteAnswer) {
        throw refused(deleteAnswer);
      }
    },
  };

  return { calls, ok: { rest: { git } } as unknown as Octokit };
}

function refused({ status, message }: Answer): Error {
  return Object.assign(new Error(`${message} - https://docs.github.com/rest`), {
    status,
  });
}

const CREATE = "create:refs/heads/lore/work@base-sha";
const DELETE = "delete:heads/lore/work";

describe("createBranch", () => {
  it("creates the branch at the head of its base", async () => {
    const { ok, calls } = scene([]);

    await createBranch(ok, "acme/app", "lore/work", "main");

    expect(calls).toEqual([CREATE]);
  });

  it("deletes a branch GitHub says already exists and creates it again from base", async () => {
    const { ok, calls } = scene([EXISTS]);

    await createBranch(ok, "acme/app", "lore/work", "main");

    expect(calls).toEqual([CREATE, DELETE, CREATE]);
  });

  it("refuses, deleting nothing, a branch GitHub says already exists when the caller asked to keep an existing one", async () => {
    const { ok, calls } = scene([EXISTS]);

    await expect(
      createNewBranch(ok, "acme/app", "lore/work", "main"),
    ).rejects.toEqual(new BranchExistsError("lore/work"));
    expect(calls).toEqual([CREATE]);
  });

  it("deletes and cuts again a branch that exists only while it still ends at the commit the caller names", async () => {
    const { ok, calls } = scene([EXISTS], undefined, "sha-lore");

    await recreateBranchAt(ok, "acme/app", {
      branch: "lore/work",
      base: "main",
      head: "sha-lore",
    });

    expect(calls).toEqual([CREATE, DELETE, CREATE]);
  });

  it("refuses, deleting nothing, a branch that exists and ends at another commit than the caller names", async () => {
    const { ok, calls } = scene([EXISTS], undefined, "sha-somebody-pushed");

    await expect(
      recreateBranchAt(ok, "acme/app", {
        branch: "lore/work",
        base: "main",
        head: "sha-lore",
      }),
    ).rejects.toEqual(new BranchMovedError("lore/work"));
    expect(calls).toEqual([CREATE]);
  });

  it("cuts the branch at the commit the caller names instead of the base branch's head of the moment, on each of the three ways to cut", async () => {
    const fresh = scene([]);
    const kept = scene([]);
    const recut = scene([EXISTS], undefined, "sha-lore");
    const at = { sha: "sha-read" };

    await createBranch(fresh.ok, "acme/app", "lore/work", at);
    await createNewBranch(kept.ok, "acme/app", "lore/work", at);
    await recreateBranchAt(recut.ok, "acme/app", {
      branch: "lore/work",
      base: at,
      head: "sha-lore",
    });

    expect([fresh.calls, kept.calls, recut.calls]).toEqual([
      ["create:refs/heads/lore/work@sha-read"],
      ["create:refs/heads/lore/work@sha-read"],
      [
        "create:refs/heads/lore/work@sha-read",
        DELETE,
        "create:refs/heads/lore/work@sha-read",
      ],
    ]);
  });

  it("deletes a branch for a caller that gives it up, takes one already gone for deleted, and rethrows any other refusal", async () => {
    const there = scene([]);
    const gone = scene([], MISSING);
    const refusedDelete = scene([], { status: 403, message: "Forbidden" });

    await deleteBranch(there.ok, "acme/app", "lore/work");
    await deleteBranch(gone.ok, "acme/app", "lore/work");

    await expect(
      deleteBranch(refusedDelete.ok, "acme/app", "lore/work"),
    ).rejects.toMatchObject({ status: 403 });
    expect([there.calls, gone.calls]).toEqual([[DELETE], [DELETE]]);
  });

  it("rethrows a 422 that does not say the reference exists, and deletes nothing", async () => {
    const { ok, calls } = scene([
      { status: 422, message: "Reference update failed" },
    ]);

    await expect(
      createBranch(ok, "acme/app", "lore/work", "main"),
    ).rejects.toThrow("Reference update failed");
    expect(calls).toEqual([CREATE]);
  });

  it("rethrows any other refusal of the create, such as a 403", async () => {
    const { ok, calls } = scene([
      { status: 403, message: "Resource not accessible by integration" },
    ]);

    await expect(
      createBranch(ok, "acme/app", "lore/work", "main"),
    ).rejects.toThrow("Resource not accessible by integration");
    expect(calls).toEqual([CREATE]);
  });

  it("creates again when the delete answers that the reference does not exist, with 422 or with 404", async () => {
    const gone = [MISSING, { status: 404, message: "Not Found" }];
    const seen: string[][] = [];

    for (const deleteAnswer of gone) {
      const { ok, calls } = scene([EXISTS], deleteAnswer);

      await createBranch(ok, "acme/app", "lore/work", "main");
      seen.push(calls);
    }

    expect(seen).toEqual([
      [CREATE, DELETE, CREATE],
      [CREATE, DELETE, CREATE],
    ]);
  });

  it("fails with the delete's own error when the branch is there and cannot be deleted", async () => {
    const { ok, calls } = scene([EXISTS], {
      status: 403,
      message: "Resource not accessible by integration",
    });

    await expect(
      createBranch(ok, "acme/app", "lore/work", "main"),
    ).rejects.toThrow("Resource not accessible by integration");
    expect(calls).toEqual([CREATE, DELETE]);
  });

  it("fails with the delete's own error when the delete is refused with a 422 that does not say the reference is missing", async () => {
    const { ok, calls } = scene([EXISTS], {
      status: 422,
      message: "Reference update failed",
    });

    await expect(
      createBranch(ok, "acme/app", "lore/work", "main"),
    ).rejects.toThrow("Reference update failed");
    expect(calls).toEqual([CREATE, DELETE]);
  });

  it("fails with the second create's error when the retry is refused too", async () => {
    const { ok, calls } = scene([EXISTS, EXISTS], MISSING);

    await expect(
      createBranch(ok, "acme/app", "lore/work", "main"),
    ).rejects.toThrow("Reference already exists");
    expect(calls).toEqual([CREATE, DELETE, CREATE]);
  });
});
