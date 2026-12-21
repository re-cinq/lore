import { describe, expect, it } from "vitest";
import { toPullRef } from "./platform-github-support.js";

const PULL = {
  number: 8,
  title: "Show the release on the changelog",
  head: { ref: "feat/release" },
  state: "closed",
  html_url: "https://github.com/re-cinq/lore/pull/8",
};

describe("toPullRef", () => {
  it("carries the commit a merged pull request's merge made as mergeSha bbb222", () => {
    const pull = toPullRef("re-cinq/lore", {
      ...PULL,
      merged_at: "2026-11-20T09:30:01Z",
      merge_commit_sha: "bbb222",
    });

    expect(pull.mergeSha).toBe("bbb222");
  });

  it("carries no mergeSha for a pull request closed without a merge, whose merge_commit_sha is GitHub's test merge", () => {
    const pull = toPullRef("re-cinq/lore", {
      ...PULL,
      merged_at: null,
      merge_commit_sha: "ccc333",
    });

    expect(pull).not.toHaveProperty("mergeSha");
  });
});
