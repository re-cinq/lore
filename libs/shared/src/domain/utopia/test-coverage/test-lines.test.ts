import { describe, it, expect } from "vitest";
import {
  absoluteRanges,
  parseRangesValue,
  rangesCover,
  rangesValue,
} from "./test-lines.js";

const VALUES = ["src/runner.ts:40-62,80-81", "src/z.ts:3-5"];

describe("parseRangesValue", () => {
  it("reads src/runner.ts:40-62,80-81 back as the file and its two ranges", () => {
    expect(parseRangesValue("src/runner.ts:40-62,80-81")).toEqual({
      path: "src/runner.ts",
      ranges: [
        { start: 40, end: 62 },
        { start: 80, end: 81 },
      ],
    });
  });

  it("reads src/runner.ts#step:2-24 back as the file, the symbol step and its range", () => {
    expect(parseRangesValue("src/runner.ts#step:2-24")).toEqual({
      path: "src/runner.ts",
      symbol: "step",
      ranges: [{ start: 2, end: 24 }],
    });
  });

  it("returns null for a value with no file or no range", () => {
    expect([parseRangesValue("40-62"), parseRangesValue("src/a.ts:")]).toEqual([
      null,
      null,
    ]);
  });

  it("returns the value rangesValue wrote for a path holding a colon", () => {
    const ranges = [{ start: 1, end: 2 }];

    expect(parseRangesValue(rangesValue("docs/a:b.ts", ranges))).toEqual({
      path: "docs/a:b.ts",
      ranges,
    });
  });
});

describe("rangesCover", () => {
  it("is true for src/runner.ts lines 45 and 67 and 90 and false for 44 and 68 when step starts at 43", () => {
    const values = ["src/runner.ts#step:2-24", "src/runner.ts:90-91"];
    const definitions = [{ symbol: "step", start: 43, end: 75 }];

    expect(
      [45, 67, 90, 44, 68].map((line) =>
        rangesCover(values, "src/runner.ts", line, definitions),
      ),
    ).toEqual([true, true, true, false, false]);
  });

  it("is true for src/runner.ts line 62 and line 80, the edges of two ranges", () => {
    expect([
      rangesCover(VALUES, "src/runner.ts", 62),
      rangesCover(VALUES, "src/runner.ts", 80),
    ]).toEqual([true, true]);
  });

  it("is false for src/runner.ts line 70 between its ranges and for src/x.ts, which no value names", () => {
    expect([
      rangesCover(VALUES, "src/runner.ts", 70),
      rangesCover(VALUES, "src/x.ts", 4),
    ]).toEqual([false, false]);
  });
});

describe("absoluteRanges", () => {
  it("reads src/runner.ts:25-29 and src/runner.ts#step:2-6 as lines 25-29 and 45-49 of the file when step starts at 43", () => {
    expect(
      absoluteRanges(
        ["src/runner.ts:25-29", "src/runner.ts#step:2-6", "src/z.ts:1-3"],
        "src/runner.ts",
        [{ symbol: "step", start: 43, end: 60 }],
      ),
    ).toEqual([
      { start: 25, end: 29 },
      { start: 45, end: 49 },
    ]);
  });

  it("gives nothing for src/runner.ts#gone:2-6, whose definition the file no longer has", () => {
    expect(
      absoluteRanges(["src/runner.ts#gone:2-6"], "src/runner.ts", []),
    ).toEqual([]);
  });
});
