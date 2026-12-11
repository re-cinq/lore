import { describe, it, expect } from "vitest";
import { conventionFileRole } from "./convention-file-role";

describe("conventionFileRole", () => {
  it("names the role of each kind of convention file, nested ones by their folder", () => {
    expect(
      [
        "CLAUDE.md",
        "AGENTS.md",
        ".claude/rules/db.md",
        "apps/web-ui/CLAUDE.md",
        "teams/platform/AGENTS.md",
        "docs/conventions.md",
      ].map(conventionFileRole),
    ).toEqual([
      "Instructions every agent reads first",
      "Instructions every agent reads first",
      "Rule, added when a task matches it",
      "Instructions for work under apps/web-ui/",
      "Instructions for work under teams/platform/",
      "Convention",
    ]);
  });
});
