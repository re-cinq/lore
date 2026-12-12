import { describe, it, expect } from "vitest";
import { leadParagraph, resolveUrl, splitBlocks } from "./readme-markdown";

const base = "https://raw.githubusercontent.com/re-cinq/lore/main/";

describe("resolveUrl", () => {
  it("returns an https url unchanged", () => {
    expect(resolveUrl("https://example.com/a.png", base)).toBe(
      "https://example.com/a.png",
    );
  });

  it("returns a mailto link unchanged", () => {
    expect(resolveUrl("mailto:dev@re-cinq.com", base)).toBe(
      "mailto:dev@re-cinq.com",
    );
  });

  it("returns an empty string for a data uri", () => {
    expect(resolveUrl("data:image/png;base64,AAAA", base)).toBe("");
  });

  it("returns an in-page anchor unchanged", () => {
    expect(resolveUrl("#section", base)).toBe("#section");
  });

  it("returns the url unchanged when the base is empty", () => {
    expect(resolveUrl("docs/img.png", "")).toBe("docs/img.png");
  });

  it("resolves a relative path against the base", () => {
    expect(resolveUrl("docs/img.png", base)).toBe(
      "https://raw.githubusercontent.com/re-cinq/lore/main/docs/img.png",
    );
  });

  it("returns the original url when the base is unparseable", () => {
    expect(resolveUrl("docs/img.png", "not a url")).toBe("docs/img.png");
  });
});

describe("splitBlocks", () => {
  it("splits on blank lines and trims each block", () => {
    expect(splitBlocks("# Title\n\nFirst para\n\nSecond para")).toEqual([
      "# Title",
      "First para",
      "Second para",
    ]);
  });

  it("drops empty blocks from runs of blank lines", () => {
    expect(splitBlocks("a\n\n\n  \n\nb")).toEqual(["a", "b"]);
  });

  it("returns a single-element array for one block", () => {
    expect(splitBlocks("just one block")).toEqual(["just one block"]);
  });

  it("returns an empty array for all-whitespace input", () => {
    expect(splitBlocks("   \n\n  \n")).toEqual([]);
  });
});

describe("resolveUrl scheme blocking", () => {
  it("returns an empty string for a javascript url", () => {
    expect(resolveUrl("javascript:alert(1)", base)).toBe("");
  });

  it("returns an empty string for a vbscript url even with an empty base", () => {
    expect(resolveUrl("vbscript:msgbox(1)", "")).toBe("");
  });

  it("finds the lead paragraph under the title, past badges, a centred logo, a picture alone and a code sample", () => {
    const readmes = [
      "# floor\n\nA workflow engine for pipelines of AI agents.\n\n## Install",
      "# floor\n\n[![CI](https://ci/badge.svg)](https://ci)\n[![npm](https://npm/badge.svg)](https://npm)\n\nA workflow engine.",
      '<p align="center">\n  <img src="docs/logo.png" alt="floor">\n</p>\n\nA workflow engine.',
      "![floor](docs/logo.png)\n\nA workflow engine.",
      "<!-- generated -->\n\n```sh\nnpm i floor\n\nnpx floor\n```\n\nA workflow engine.",
      "- one\n- two\n\n> quoted\n\n| a | b |\n|---|---|\n\n---\n\n[ref]: https://x\n\nA workflow engine.",
    ];

    expect(readmes.map(leadParagraph)).toEqual([
      "A workflow engine for pipelines of AI agents.",
      "A workflow engine.",
      "A workflow engine.",
      "A workflow engine.",
      "A workflow engine.",
      "A workflow engine.",
    ]);
  });

  it("drops the pictures from the lead paragraph and keeps its links and emphasis", () => {
    expect(
      leadParagraph(
        'A **workflow** engine ![diagram](d.png) for [agents](docs/agents.md) <img src="x.png"> pipelines.',
      ),
    ).toBe("A **workflow** engine for [agents](docs/agents.md) pipelines.");
  });

  it("returns null for a README with no paragraph of text", () => {
    expect(
      ["", "# Title only", "![logo](logo.png)\n\n[![CI](b.svg)](ci)"].map(
        leadParagraph,
      ),
    ).toEqual([null, null, null]);
  });
});
