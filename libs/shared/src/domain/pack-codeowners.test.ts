import { describe, expect, it } from "vitest";
import { ownedPaths, parseCodeowners } from "./codeowners.js";
import { withPackOwners } from "./pack-codeowners.js";

describe("withPackOwners", () => {
  it("adds .lore/agents/, .lore/skills/ and .lore/lines/ owned by @acme/leads when CLAUDE.md is theirs and nothing owns the pack paths", () => {
    expect(withPackOwners("CLAUDE.md @acme/leads\n")).toBe(
      [
        "CLAUDE.md @acme/leads",
        "",
        "# Lore reads these folders at the default branch: a change to them changes what this repository's agents run.",
        ".lore/agents/ @acme/leads",
        ".lore/skills/ @acme/leads",
        ".lore/lines/ @acme/leads",
        "",
      ].join("\n"),
    );
  });

  it("adds nothing to a file whose * row already gives every pack path the owner @acme/all", () => {
    expect(withPackOwners("* @acme/all\nCLAUDE.md @acme/leads\n")).toBeNull();
  });

  it("adds nothing when no row owns CLAUDE.md, since there is no owner to name", () => {
    expect(withPackOwners("docs/ @acme/writers\n")).toBeNull();
  });

  it("adds .lore/lines/ alone when .lore/agents/ and .lore/skills/ already have owners", () => {
    const text =
      "CLAUDE.md @acme/leads\n.lore/agents/ @acme/ml\n/.lore/skills/ @acme/ml";

    expect(withPackOwners(text)?.split("\n").slice(-3)).toEqual([
      "# Lore reads these folders at the default branch: a change to them changes what this repository's agents run.",
      ".lore/lines/ @acme/leads",
      "",
    ]);
  });

  it("adds nothing to its own output for CLAUDE.md @acme/leads @bob", () => {
    const once = withPackOwners("CLAUDE.md @acme/leads @bob\n");

    expect(withPackOwners(once ?? "")).toBeNull();
  });

  it("gives .lore/agents/reviewer.md an owner after the entries are added, so a pull request changing it touches a code owner's path", () => {
    const rows = parseCodeowners(
      withPackOwners("CLAUDE.md @acme/leads\n") ?? "",
    );

    expect(
      ownedPaths([".lore/agents/reviewer.md", "src/index.ts"], rows),
    ).toEqual([".lore/agents/reviewer.md"]);
  });
});
