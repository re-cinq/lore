import { describe, expect, it } from "vitest";
import { writtenDependencies } from "./ticket-dependencies.js";

describe("writtenDependencies", () => {
  it.each([
    ["Depends on #406", [406]],
    ["depends on #406", [406]],
    ["Blocked by #12", [12]],
    ["Do this after #8.", [8]],
    ["Needs #3", [3]],
    ["Requires #21", [21]],
  ])("returns the dependency of %s", (body, expected) => {
    expect(writtenDependencies(body, 99)).toEqual(expected);
  });

  it("returns every number of the list in Depends on: #12, #13 and #14", () => {
    expect(writtenDependencies("Depends on: #12, #13 and #14", 99)).toEqual([
      12, 13, 14,
    ]);
  });

  it("returns 4057 and 4231 for the planner's bold **Depends on:** #4057, #4231", () => {
    expect(writtenDependencies("**Depends on:** #4057, #4231", 99)).toEqual([
      4057, 4231,
    ]);
  });

  it("returns 3 for a bold phrase before its colon, **Blocked by**: #3", () => {
    expect(writtenDependencies("**Blocked by**: #3", 99)).toEqual([3]);
  });

  it("returns nothing for Part of #5", () => {
    expect(writtenDependencies("Part of #5", 99)).toEqual([]);
  });

  it("returns each number once for two sentences naming #7", () => {
    expect(writtenDependencies("Depends on #7.\nAlso needs #7.", 99)).toEqual([
      7,
    ]);
  });

  it("returns nothing for a ticket that depends on itself", () => {
    expect(writtenDependencies("Depends on #99", 99)).toEqual([]);
  });

  it("returns nothing for a dependency inside a fenced code block", () => {
    expect(
      writtenDependencies("```\nDepends on #4\n```\nNo others.", 99),
    ).toEqual([]);
  });

  it("returns nothing for a dependency on a quoted line", () => {
    expect(writtenDependencies("> Depends on #4", 99)).toEqual([]);
  });

  it("returns nothing for a dependency in another repository", () => {
    expect(writtenDependencies("Depends on acme/other#4", 99)).toEqual([]);
  });

  it("returns nothing for an empty body", () => {
    expect(writtenDependencies("", 99)).toEqual([]);
  });
});
