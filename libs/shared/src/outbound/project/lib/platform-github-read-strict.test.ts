import { describe, expect, it } from "vitest";
import type { Octokit } from "octokit";
import { getFileContentStrict } from "./platform-github-read-strict.js";

function github(answer: () => unknown) {
  const asked: unknown[] = [];
  const repos = {
    getContent: async (params: unknown) => {
      asked.push(params);

      return { data: answer() };
    },
  };

  return { ok: { rest: { repos } } as unknown as Octokit, asked };
}

const failing = (status: number) => () => {
  throw Object.assign(new Error(`GitHub answered ${status}`), { status });
};

describe("getFileContentStrict", () => {
  it("reads specs/a/spec.md of re-cinq/lore at abc123 as its text", async () => {
    const { ok, asked } = github(() => ({
      type: "file",
      content: Buffer.from("- FR1 — Adds.").toString("base64"),
    }));

    expect({
      text: await getFileContentStrict(
        ok,
        "re-cinq/lore",
        "specs/a/spec.md",
        "abc123",
      ),
      asked,
    }).toEqual({
      text: "- FR1 — Adds.",
      asked: [
        {
          owner: "re-cinq",
          repo: "lore",
          path: "specs/a/spec.md",
          ref: "abc123",
        },
      ],
    });
  });

  it("answers null for a 404 and throws for a 403 rate limit and a 503", async () => {
    const read = (status: number) =>
      getFileContentStrict(
        github(failing(status)).ok,
        "re-cinq/lore",
        "specs/a/spec.md",
        "abc123",
      );

    expect(await read(404)).toBeNull();
    await expect(read(403)).rejects.toThrow("GitHub answered 403");
    await expect(read(503)).rejects.toThrow("GitHub answered 503");
  });
});
