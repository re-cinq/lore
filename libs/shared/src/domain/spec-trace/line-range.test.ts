import { describe, it, expect } from "vitest";
import { mergeRanges } from "./line-range.js";

describe("mergeRanges", () => {
  it("merges 12-20, 3-5, 4-9 and 10-11 into 3-20, overlapping and adjacent ranges alike", () => {
    expect(
      mergeRanges([
        [12, 20],
        [3, 5],
        [4, 9],
        [10, 11],
      ]),
    ).toEqual([[3, 20]]);
  });

  it("keeps 3-5 and 9-14 apart, as line 6 to 8 lies between them", () => {
    expect(
      mergeRanges([
        [9, 14],
        [3, 5],
      ]),
    ).toEqual([
      [3, 5],
      [9, 14],
    ]);
  });
});
