import { describe, it, expect } from "vitest";
import { segmentStatements, statementLineSpans } from "./spec-segment.js";

const MARKDOWN = [
  "# A",
  "",
  "The runner counts rounds. It stops",
  "at ten rounds.",
  "",
  "- A list item that",
  "  runs on.",
].join("\n");

describe("a statement's own lines", () => {
  it("gives each sentence the lines it spans within its paragraph and a list item its last continuation line, and leaves the statements' own line at the paragraph's first", () => {
    expect({
      spans: statementLineSpans(MARKDOWN).map(({ line, endLine }) => [
        line,
        endLine,
      ]),
      statements: segmentStatements(MARKDOWN).map(({ line }) => line),
    }).toEqual({
      spans: [
        [3, 3],
        [3, 4],
        [6, 7],
      ],
      statements: [3, 3, 6],
    });
  });
});
