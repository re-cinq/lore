import { describe, it, expect } from "vitest";
import { configuredLlmUses, llmConfigProblems } from "./llm-config-problems.js";

describe("llmConfigProblems", () => {
  it("reports LORE_FACT_MODEL missing when LORE_LLM_PROVIDER is openai and no model is set", () => {
    const env = {
      LORE_LLM_PROVIDER: "openai",
      OPENAI_API_KEY: "k",
      OPENAI_BASE_URL: "http://gw",
    };

    expect(llmConfigProblems(env, [])).toEqual([
      "LORE_FACT_MODEL is not set: the openai provider needs the model or deployment name",
    ]);
  });

  it("reports LORE_CONTEXT_LLM_MODEL and LORE_FACT_MODEL missing when the context use names openai with no model", () => {
    const env = {
      LORE_LLM_PROVIDER: "gemini",
      LORE_CONTEXT_LLM_PROVIDER: "openai",
      OPENAI_API_KEY: "k",
      OPENAI_BASE_URL: "http://gw",
    };

    expect(llmConfigProblems(env, ["context"])).toEqual([
      "LORE_CONTEXT_LLM_MODEL and LORE_FACT_MODEL are not set: the context use's openai provider needs the model or deployment name",
    ]);
  });

  it("lists context and eval as the uses when LORE_CONTEXT_LLM_PROVIDER and LORE_EVAL_LLM_PROVIDER are set", () => {
    const env = {
      LORE_LLM_PROVIDER: "openai",
      LORE_CONTEXT_LLM_PROVIDER: "openai",
      LORE_EVAL_LLM_PROVIDER: "gemini",
      LORE_EVAL_LLM_MODEL: "g",
      LORE_FACT_MODEL: "m",
    };

    expect(configuredLlmUses(env)).toEqual(["context", "eval"]);
  });
});
