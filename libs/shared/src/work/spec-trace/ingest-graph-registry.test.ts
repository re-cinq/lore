import { describe, it, expect } from "vitest";
import { selectIngestFiles } from "./ingest-graph-registry.js";

const TREE = [
  "specs/auth/spec.md",
  "specs/auth/plan.md",
  ".specify/overview.md",
  "adrs/0001-auth.md",
  "src/auth.ts",
  "src/auth.test.ts",
  "src/types.d.ts",
  "README.md",
];

describe("selectIngestFiles", () => {
  it("selects specs/ and .specify/ markdown for the specs kind", () => {
    expect(selectIngestFiles(TREE, "specs")).toEqual([
      "specs/auth/spec.md",
      "specs/auth/plan.md",
      ".specify/overview.md",
    ]);
  });

  it("selects only adrs/ markdown for the adrs kind", () => {
    expect(selectIngestFiles(TREE, "adrs")).toEqual(["adrs/0001-auth.md"]);
  });

  it("selects no files for an unknown kind", () => {
    expect(selectIngestFiles(TREE, "docs")).toEqual([]);
  });

  it("uses manifest globs (replacing the prefix defaults) when patterns are given", () => {
    const tree = [
      "specs/auth/spec.md",
      "design/decisions/x.md",
      "design/draft.md",
      "docs/notes.md",
    ];

    expect(
      selectIngestFiles(tree, "specs", { patterns: ["design/**/*.md"] }),
    ).toEqual(["design/decisions/x.md", "design/draft.md"]);
  });
});
