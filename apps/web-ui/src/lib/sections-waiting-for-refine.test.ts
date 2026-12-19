import { describe, it, expect } from "vitest";
import { planWith, textBlock } from "@re-cinq/planning-document/testing";
import { sectionsWaitingForRefine } from "./sections-waiting-for-refine";

const settledComment = (commentId: string) =>
  textBlock("comment", { commentId, resolved: true, used: false }, "text");

describe("sectionsWaitingForRefine", () => {
  it("returns 3 for a resolved unused comment in each of three sections and one in prototype", () => {
    const blocks = planWith("feature", {
      intent: [settledComment("c1")],
      scope: [settledComment("c2")],
      kpis: [settledComment("c3")],
      prototype: [settledComment("c4")],
    });

    expect(sectionsWaitingForRefine(blocks, "feature")).toBe(3);
  });
});
