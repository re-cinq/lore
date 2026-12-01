import { describe, it, expect } from "vitest";
import { RepoSettingsSchema } from "./repo-settings.js";

describe("RepoSettingsSchema base_image", () => {
  it("accepts an approved base_image, null, or omitted base_image", () => {
    expect(
      [
        { base_image: "ghcr.io/re-cinq/lore-agent-node:latest" },
        { base_image: "ghcr.io/re-cinq/lore-agent:latest" },
        { base_image: null },
        {},
      ].map((input) => RepoSettingsSchema.safeParse(input).success),
    ).toEqual([true, true, true, true]);
  });

  it("rejects base_image values exceeding 256 characters or with invalid container-image characters", () => {
    const overLimit = `ghcr.io/re-cinq/lore-agent:${"a".repeat(250)}`;

    expect(
      [
        overLimit,
        "ghcr.io/re-cinq/lore-agent:latest; rm -rf /",
        "ghcr.io/re-cinq/lore-agent:latest $(whoami)",
        "",
      ].map(
        (base_image) => RepoSettingsSchema.safeParse({ base_image }).success,
      ),
    ).toEqual([false, false, false, false]);
  });

  it("rejects valid container-image references absent from the approved-image list", () => {
    expect(
      [
        "evil.registry.io/attacker/image:latest",
        "ubuntu:24.04",
        "python:3.12-slim",
        "alpine:latest",
      ].map(
        (base_image) => RepoSettingsSchema.safeParse({ base_image }).success,
      ),
    ).toEqual([false, false, false, false]);
  });
});
