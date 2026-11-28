import { describe, expect, it } from "vitest";
import { modelOptionLabel } from "./model-option-label";

describe("modelOptionLabel", () => {
  it("marks Sonnet 5.5 not listed on any cluster when the verified catalogs list only claude-haiku-5-5", () => {
    const sonnet = { id: "claude-sonnet-5-5", label: "Sonnet 5.5" };
    const listed = { verified: true, models: ["claude-haiku-5-5"] };

    expect(modelOptionLabel(sonnet, listed)).toEqual(
      "Sonnet 5.5 — not listed on any cluster",
    );
  });
});
