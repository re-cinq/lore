import { describe, expect, it } from "vitest";
import { bakedBuild, bakedBuildOf } from "./baked-build.js";
import { adapterBuild } from "./versions-api.js";

describe("bakedBuildOf", () => {
  it("answers version 2.5.0 and commit feed123 when both were baked", () => {
    expect(bakedBuildOf("2.5.0", "feed123")).toEqual({
      version: "2.5.0",
      commit: "feed123",
    });
  });

  it("answers null when the version, the commit or both are missing or empty", () => {
    expect([
      bakedBuildOf(undefined, undefined),
      bakedBuildOf("2.5.0", undefined),
      bakedBuildOf(undefined, "feed123"),
      bakedBuildOf("", "feed123"),
      bakedBuildOf("2.5.0", ""),
    ]).toEqual([null, null, null, null, null]);
  });
});

describe("bakedBuild", () => {
  it("answers null outside a bundle, where nothing was baked", () => {
    expect(bakedBuild()).toBeNull();
  });
});

describe("adapterBuild", () => {
  it("answers the baked commit feed123", async () => {
    expect(await adapterBuild({ version: "2.5.0", commit: "feed123" })).toBe(
      "feed123",
    );
  });

  it("answers null for no bundle", async () => {
    expect(await adapterBuild(null)).toBeNull();
  });
});
