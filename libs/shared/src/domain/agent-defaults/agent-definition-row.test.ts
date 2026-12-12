import { describe, it, expect } from "vitest";
import { parseAgentDefaultFile } from "./agent-definition-row.js";

const REVIEW = [
  "---",
  "review_required: false",
  "model: gemini-4-argon",
  "image: ${LORE_AGENT_IMAGE}",
  "timeout_minutes: 25",
  "prices:",
  "  gemini-4-argon:",
  "    input_per_million: 2",
  "    output_per_million: 10",
  "config:",
  "  max_turns: 150",
  "  skills_source: ${LORE_SKILLS_URL}",
  "  env:",
  "    LORE_TEST_POLICY: none",
  "---",
  "Review the pull request.",
  "",
  "Task: {description}",
  "",
].join("\n");

describe("parseAgentDefaultFile", () => {
  it("reads model_fallback claude-sonnet-5-5 from review.md's frontmatter onto the row", () => {
    const withFallback = REVIEW.replace(
      "model: gemini-4-argon\n",
      "model: gemini-4-argon\nmodel_fallback: claude-sonnet-5-5\n",
    );

    expect(parseAgentDefaultFile("review", withFallback).model_fallback).toBe(
      "claude-sonnet-5-5",
    );
  });

  it("reads review.md's frontmatter as the org-default row and its body as the prompt", () => {
    expect(parseAgentDefaultFile("review", REVIEW)).toEqual({
      name: "review",
      model: "gemini-4-argon",
      model_fallback: null,
      timeout_minutes: 25,
      prompt: "Review the pull request.\n\nTask: {description}\n",
      image: "${LORE_AGENT_IMAGE}",
      execution_mode: "claude-code",
      review_required: false,
      project_id: null,
      config: {
        max_turns: 150,
        skills_source: "${LORE_SKILLS_URL}",
        env: { LORE_TEST_POLICY: "none" },
      },
    });
  });

  it("reads def-validate.md with an empty body as a station row with a null prompt", () => {
    const text = [
      "---",
      "execution_mode: station",
      "timeout_minutes: 15",
      "config:",
      "  command: [lore-station, validate]",
      "---",
      "",
    ].join("\n");

    expect(parseAgentDefaultFile("def-validate", text)).toEqual({
      name: "def-validate",
      model: null,
      model_fallback: null,
      timeout_minutes: 15,
      prompt: null,
      image: null,
      execution_mode: "station",
      review_required: false,
      project_id: null,
      config: { command: ["lore-station", "validate"] },
    });
  });

  it("refuses general.md with a misspelled prompt_template key instead of dropping it", () => {
    const text = ["---", "prompt_tempalte: hi", "---", "Do it.", ""].join("\n");

    expect(() => parseAgentDefaultFile("general", text)).toThrow(
      /general\.md.*prompt_tempalte/,
    );
  });

  it("refuses general.md with no frontmatter", () => {
    expect(() => parseAgentDefaultFile("general", "Do it.\n")).toThrow(
      new Error("general.md: missing the --- frontmatter block"),
    );
  });
});
