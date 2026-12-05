import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bakedBuild, bakedBuildOf } from "./baked-build.js";
import { adapterBuild } from "./versions-api.js";

function markerHolding(text: string): string {
  const marker = join(mkdtempSync(join(tmpdir(), "lore-marker-")), "head");

  writeFileSync(marker, text);

  return marker;
}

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
  it("answers the baked commit feed123 and not the marker's 0ld0000", async () => {
    expect(
      await adapterBuild(
        { version: "2.5.0", commit: "feed123" },
        markerHolding("0ld0000\n"),
      ),
    ).toBe("feed123");
  });

  it("answers the marker's abc1234, trimmed, for an adapter that is no bundle", async () => {
    expect(await adapterBuild(null, markerHolding("abc1234\n"))).toBe(
      "abc1234",
    );
  });

  it("answers null for no bundle and no marker file, or an empty one", async () => {
    expect([
      await adapterBuild(null, join(tmpdir(), "lore-no-such-marker")),
      await adapterBuild(null, markerHolding("\n")),
    ]).toEqual([null, null]);
  });
});
