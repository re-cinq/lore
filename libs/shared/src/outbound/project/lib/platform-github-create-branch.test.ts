import type { Octokit } from "octokit";
import { describe, expect, it } from "vitest";
import { createBranch } from "./platform-github-branch-create.js";

interface Answer {
  status: number;
  message: string;
}

const EXISTS: Answer = { status: 422, message: "Reference already exists" };
const MISSING: Answer = { status: 422, message: "Reference does not exist" };

function scene(creates: Answer[], deleteAnswer?: Answer) {
  const calls: string[] = [];
  const pending = [...creates];
  const git = {
    getRef: async () => ({ data: { object: { sha: "base-sha" } } }),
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
