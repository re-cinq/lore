import { describe, it, expect } from "vitest";
import { APPROVED_IMAGE_IDS, BaseImageSchema } from "./approved-images.js";

describe("BaseImageSchema", () => {
  it("accepts every approved image and refuses over-long, malformed and unapproved ones", () => {
    const approved = APPROVED_IMAGE_IDS.map(
      (id) => BaseImageSchema.safeParse(id).success,
    );
    const refused = [
      `ghcr.io/re-cinq/lore-agent:${"a".repeat(250)}`,
      "ghcr.io/re-cinq/lore-agent:latest; rm -rf /",
      "",
      "python:3.12-slim",
      "ghcr.io/re-cinq/lore-agent:abc1234",
    ].map((v) => BaseImageSchema.safeParse(v).success);

    expect([approved, refused]).toEqual([
      APPROVED_IMAGE_IDS.map(() => true),
      [false, false, false, false, false],
    ]);
  });
});
