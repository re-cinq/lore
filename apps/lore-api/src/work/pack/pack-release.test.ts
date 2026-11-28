import { describe, expect, it } from "vitest";
import { packReleaseCheck } from "./pack-release.js";

describe("packReleaseCheck", () => {
  it("refuses a pack written for Lore >=1.2.0 on a Lore running v1.1.1, naming both versions", () => {
    expect(packReleaseCheck('lore: ">=1.2.0"\n', "v1.1.1")).toEqual({
      verdict: "refused",
      reason:
        "the pack is written for Lore >=1.2.0 and this install runs v1.1.1: upgrade Lore before you pull these lines",
    });
  });

  it("accepts unverified a pack written for Lore >=1.2.0 on an install that does not know its release", () => {
    expect(packReleaseCheck('lore: ">=1.2.0"\n', null)).toEqual({
      verdict: "unverified",
      reason:
        "the pack is written for Lore >=1.2.0, but this install does not know its release (LORE_RELEASE is unset), so the pack's lines are not checked against it",
    });
  });

  it("accepts unverified a pack with no lore-pack.yaml on an install running v1.1.1", () => {
    expect(packReleaseCheck(undefined, "v1.1.1")).toEqual({
      verdict: "unverified",
      reason:
        'the pack declares no Lore release (lore-pack.yaml with lore: ">=x.y.z"), so its lines are not checked against v1.1.1',
    });
  });

  it("accepts unverified a pack whose lore range soon is not a semver range, on v1.1.1", () => {
    expect(packReleaseCheck('lore: "soon"\n', "v1.1.1")).toEqual({
      verdict: "unverified",
      reason:
        'the pack declares no Lore release (lore-pack.yaml with lore: ">=x.y.z"), so its lines are not checked against v1.1.1',
    });
  });

  it("accepts unverified a pack whose lore-pack.yaml is not YAML, without throwing", () => {
    expect(packReleaseCheck("lore: [unclosed\n", "v1.1.1")).toEqual({
      verdict: "unverified",
      reason:
        'the pack declares no Lore release (lore-pack.yaml with lore: ">=x.y.z"), so its lines are not checked against v1.1.1',
    });
  });

  it("accepts unverified a pack written for Lore >=1.2.0 on an install whose LORE_RELEASE latest is not a version", () => {
    expect(packReleaseCheck('lore: ">=1.2.0"\n', "latest")).toEqual({
      verdict: "unverified",
      reason:
        "the pack is written for Lore >=1.2.0, but this install's LORE_RELEASE latest is not a release, so the pack's lines are not checked against it",
    });
  });
});
