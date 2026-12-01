import { describe, expect, it } from "vitest";
import { findRottenAnchors, formatAnchorRotComment } from "./anchor-rot.js";

const FILES: Record<string, string> = {
  "src/ok.ts": "// note\nexport const a = 1;\n",
  "src/blank.ts": "a\n\nb\n",
  "src/c.ts": "// hi\ncode\n",
  "cfg/c.yaml": "a:\n  # off\n",
};
const headFiles = (files: Record<string, string>) => ({
  exists: new Set(Object.keys(files)),
  contents: new Map(Object.entries(files)),
});
const doc = (content: string) => [{ path: "specs/x/spec.md", content }];

describe("findRottenAnchors", () => {
  it("flags missing files, past-EOF, blank and comment lines for both link styles and keeps live anchors", () => {
    const rotten = findRottenAnchors(
      doc(
        [
          "([a](../../src/ok.ts#L2))",
          "([b](src/ok.ts#L2))",
          "([c](../../src/nope.ts#L1))",
          "([d](src/ok.ts#L9))",
          "([e](../../src/blank.ts#L2))",
          "([f](src/c.ts#L1))",
          "([g](cfg/c.yaml#L2))",
        ].join("\n"),
      ),
      headFiles(FILES),
    );

    const comment = formatAnchorRotComment(rotten);

    expect({
      reasons: rotten.map((r) => r.reason),
      listsMissing: comment.includes("src/nope.ts#L1"),
      listsYaml: comment.includes("cfg/c.yaml#L2"),
      listsLive: comment.includes("ok.ts#L2"),
    }).toEqual({
      reasons: [
        "missing file",
        "past end of file",
        "blank line",
        "comment line",
        "comment line",
      ],
      listsMissing: true,
      listsYaml: true,
      listsLive: false,
    });
  });

  it("treats block, SQL and ini comment lines as comments but not a pointer dereference", () => {
    const files: Record<string, string> = {
      "src/c.txt": "/* a\n * b\n */\n-- sql\n; ini\n*p = 1;\n",
    };
    const rotten = findRottenAnchors(
      doc(
        [1, 2, 3, 4, 5, 6].map((line) => `[l](src/c.txt#L${line})`).join("\n"),
      ),
      headFiles(files),
    );

    expect(rotten.map((r) => [r.link, r.reason])).toEqual([
      ["src/c.txt#L1", "comment line"],
      ["src/c.txt#L2", "comment line"],
      ["src/c.txt#L3", "comment line"],
      ["src/c.txt#L4", "comment line"],
      ["src/c.txt#L5", "comment line"],
    ]);
  });

  it("checks the start line of a range link", () => {
    const files: Record<string, string> = {
      "src/r.ts": "// c\nexport const a = 1;\n",
    };
    const rotten = findRottenAnchors(
      doc("[a](src/r.ts#L1-L2) [b](src/r.ts#L2-L3) [c](src/r.ts#L2-3)"),
      headFiles(files),
    );

    expect(rotten.map((r) => [r.link, r.reason])).toEqual([
      ["src/r.ts#L1", "comment line"],
    ]);
  });

  it("leaves links with a URL scheme unchecked", () => {
    const rotten = findRottenAnchors(
      doc(
        [
          "[a](https://github.com/re-cinq/re-lint/blob/v1.8.0/src/cli/reanchor.test.mjs#L138)",
          "[b](http://example.com/src/a.ts#L3)",
          "[c](src/nope.ts#L1)",
        ].join("\n"),
      ),
      headFiles(FILES),
    );

    expect(rotten.map((r) => [r.link, r.reason])).toEqual([
      ["src/nope.ts#L1", "missing file"],
    ]);
  });
});
