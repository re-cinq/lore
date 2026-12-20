import { describe, expect, it } from "vitest";
import { loadAgentDefaults } from "./agent-defaults-files.js";
import { shippedFloorAgents } from "./pipeline-agents.js";

describe("plan-analyze multi-section Refine prompt (FR-28)", () => {
  it("tells plan-analyze to read refine as a sections list and refine every listed section and no other in one pass, keeping whole-plan drafts when no refine is pending", () => {
    const shippedDefault = loadAgentDefaults().find(
      (def) => def.name === "plan-analyze",
    )?.prompt;
    const floorDefault = shippedFloorAgents().get("plan-analyze")?.prompt;
    const expected = {
      readsSectionsList: true,
      dropsSingleSlotOnlyClaim: true,
      editsEveryListedSection: true,
      leavesOtherSectionsAlone: true,
      writesAnsweredAndResolved: true,
      noRefineDraftsWholePlan: true,
    };

    expect(promptSummary(shippedDefault)).toEqual(expected);
    expect(promptSummary(floorDefault)).toEqual(expected);
  });
});

function promptSummary(raw: string | null | undefined) {
  const prompt = promptOnOneLine(raw);

  return {
    readsSectionsList:
      /refine:\s*\{[\s\S]*?sections:\s*\[\s*\{[^}]*slot[^}]*title[^}]*\}\s*\]/i.test(
        prompt,
      ) && prompt.includes("brief"),
    dropsSingleSlotOnlyClaim:
      !prompt.includes("`refine: {slot, title, brief}`") &&
      !prompt.includes("the only section you were asked to change"),
    editsEveryListedSection:
      /(?:every|each)(?:\s+of\s+those)?\s+(?:listed|asked|named)\s+sections?|(?:every|each)\s+section\s+(?:in\s+(?:`?sections`?|that\s+list|the\s+list)|it\s+lists|the\s+(?:ask|read)\s+(?:lists|names)|listed|named|that\s+`?sections`?\s+lists)|(?:every|each)\s+of\s+(?:the|those)\s+(?:listed\s+)?sections/i.test(
        prompt,
      ),
    leavesOtherSectionsAlone:
      /no other|only where a settled answer|leave every other section/i.test(
        prompt,
      ),
    writesAnsweredAndResolved:
      prompt.includes("Write in every answered question") &&
      prompt.includes("Read each resolved thread to its last message"),
    noRefineDraftsWholePlan:
      prompt.includes("answers no `refine`") &&
      prompt.includes("draft of the whole plan"),
  };
}

function promptOnOneLine(prompt: string | null | undefined): string {
  return (prompt ?? "").replace(/\s+/g, " ");
}
