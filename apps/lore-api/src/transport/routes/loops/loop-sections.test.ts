import { describe, expect, it } from "vitest";
import { SectionLimitsQuery } from "./loop-sections.js";

describe("SectionLimitsQuery", () => {
  it("reads limits of 5 and 10 from the query strings", () => {
    expect(
      SectionLimitsQuery.safeParse({ recent: "5", backlog: "10" }).data,
    ).toEqual({ recent: 5, backlog: 10 });
  });

  it("refuses a recent limit of 0 and a parked limit of 1000, reading no limits", () => {
    expect(
      [{ recent: "0" }, { parked: "1000" }]
        .map((query) => SectionLimitsQuery.safeParse(query))
        .map((parsed) => [parsed.success, parsed.data]),
    ).toEqual([
      [false, undefined],
      [false, undefined],
    ]);
  });
});
