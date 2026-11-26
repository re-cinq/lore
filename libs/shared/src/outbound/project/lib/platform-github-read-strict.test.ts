import { describe, expect, it } from "vitest";
import type { Octokit } from "octokit";
import { getFileContentStrict } from "./platform-github-read-strict.js";

function github(answer: (asked: number) => unknown) {
  const asked: unknown[] = [];
  const repos = {
    getContent: async (params: unknown) => {
      asked.push(params);

      return { data: answer(asked.length) };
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
      size: 13,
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
          mediaType: { format: "object" },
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

  it("reads an empty specs/a/spec.md as an empty text, not as a missing file", async () => {
    const { ok } = github(() => ({ type: "file", size: 0, content: "" }));

    expect(
      await getFileContentStrict(ok, "re-cinq/lore", "specs/a/spec.md", "abc"),
    ).toBe("");
  });

  it("asks for a 2 MB spec with the object media type and, its text left out inline, reads it again raw at the same commit", async () => {
    const { ok, asked } = github((call) =>
      call === 1
        ? { type: "file", size: 2_000_000, encoding: "none", content: "" }
        : "- FR1 — Large.",
    );
    const text = await getFileContentStrict(
      ok,
      "re-cinq/lore",
      "specs/big/spec.md",
      "abc123",
    );

    expect({ text, object: asked[0], raw: asked[1] }).toEqual({
      text: "- FR1 — Large.",
      object: {
        owner: "re-cinq",
        repo: "lore",
        path: "specs/big/spec.md",
        ref: "abc123",
        mediaType: { format: "object" },
      },
      raw: {
        owner: "re-cinq",
        repo: "lore",
        path: "specs/big/spec.md",
        ref: "abc123",
        mediaType: { format: "raw" },
      },
    });
  });

  it("decodes a raw answer GitHub sends as octet-stream bytes as UTF-8, as it takes a raw string", async () => {
    const tooLarge = { type: "file", size: 2_000_000, encoding: "none" };
    const readRaw = (raw: unknown) =>
      getFileContentStrict(
        github((call) => (call === 1 ? { ...tooLarge, content: "" } : raw)).ok,
        "re-cinq/lore",
        "specs/big/spec.md",
        "abc123",
      );
    const bytes = new TextEncoder().encode("- FR1 — Groß.");

    expect([
      await readRaw(bytes.buffer),
      await readRaw("- FR1 — Groß."),
    ]).toEqual(["- FR1 — Groß.", "- FR1 — Groß."]);
  });
});
