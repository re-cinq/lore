import { describe, it, expect } from "vitest";
import { statementItems } from "./doc-statements.js";

const SPEC = [
  "## Chain",
  "",
  "- FR1 — Every document is pushed.",
  "- FR2 — Settings decide.",
  "",
  "## Chain",
  "",
  "A second section with the same heading.",
  "",
].join("\n");

describe("statementItems", () => {
  it("returns one stmt item per statement with no doc_time though the commit is dated 2026-10-15T10:00:00Z, and no doc item", () => {
    const pushed = statementItems({
      repo: "re-cinq/lore",
      path: "specs/mirror/spec.md",
      content: SPEC,
      commit: "0123456789abcdef0123456789abcdef01234567",
      commitTime: "2026-10-15T10:00:00Z",
      kind: "spec",
    });

    expect(
      pushed.map(({ externalId, doc_time }) => [externalId, doc_time]),
    ).toEqual([
      ["stmt:specs/mirror/spec.md#s:fr1", undefined],
      ["stmt:specs/mirror/spec.md#s:fr2", undefined],
      ["stmt:specs/mirror/spec.md#s:3f7067d9", undefined],
    ]);
  });
});
