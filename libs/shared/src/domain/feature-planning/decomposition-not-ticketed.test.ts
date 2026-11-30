import { describe, expect, it } from "vitest";
import { parseDecomposition } from "./decomposition-result.js";

describe("parseDecomposition not_ticketed", () => {
  it("keeps the not_ticketed statements as written, dropping blanks", () => {
    const entry = {
      line: 4,
      text: "Template rule: add an owner table",
      reason: "rule of the template itself",
    };
    const { not_ticketed: unticketed } = parseDecomposition({
      not_ticketed: [entry, "", 3],
      stories: [],
    });

    expect(unticketed).toEqual([entry]);
  });
});
