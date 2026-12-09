import { describe, expect, it } from "vitest";
import { belowVersionOf } from "./below-version.js";

describe("belowVersionOf", () => {
  it("returns 35c9e97:4f1c2aa for build 35c9e97 and pack commit 4f1c2aa", () => {
    expect(belowVersionOf("35c9e97", "4f1c2aa")).toEqual("35c9e97:4f1c2aa");
  });

  it("returns 35c9e97:none for build 35c9e97 and no organisation pack", () => {
    expect(belowVersionOf("35c9e97", null)).toEqual("35c9e97:none");
  });

  it("returns dev:4f1c2aa for a missing or empty build", () => {
    expect([
      belowVersionOf(undefined, "4f1c2aa"),
      belowVersionOf("", "4f1c2aa"),
    ]).toEqual(["dev:4f1c2aa", "dev:4f1c2aa"]);
  });
});
