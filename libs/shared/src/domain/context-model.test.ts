import { describe, expect, it } from "vitest";
import { contextModelOf, contextSettingError } from "./context-model.js";

describe("contextModelOf", () => {
  it("takes vertex gemini-4-hydrogen from the settings page over the env", () => {
    expect(
      contextModelOf(
        {
          context_llm_provider: "vertex",
          context_llm_model: "gemini-4-hydrogen",
        },
        {
          LORE_CONTEXT_LLM_PROVIDER: "anthropic",
          LORE_CONTEXT_LLM_MODEL: "claude-haiku-5-5",
        },
      ),
    ).toEqual({ provider: "vertex", model: "gemini-4-hydrogen" });
  });

  it("gives vertex gemini-4-hydrogen when the settings name vertex and no model", () => {
    expect(contextModelOf({ context_llm_provider: "vertex" }, {})).toEqual({
      provider: "vertex",
      model: "gemini-4-hydrogen",
    });
  });

  it("turns the builder off when the settings say off, whatever the env names", () => {
    expect(
      contextModelOf(
        { context_llm_provider: "off" },
        { LORE_CONTEXT_LLM_PROVIDER: "vertex" },
      ),
    ).toBeNull();
  });

  it("falls back to LORE_CONTEXT_LLM_PROVIDER and LORE_CONTEXT_LLM_MODEL when nothing is saved", () => {
    expect(
      contextModelOf(
        {},
        {
          LORE_CONTEXT_LLM_PROVIDER: "anthropic",
          LORE_CONTEXT_LLM_MODEL: "claude-haiku-5-5",
        },
      ),
    ).toEqual({ provider: "anthropic", model: "claude-haiku-5-5" });
  });

  it("writes with openai and a blank model when nothing is saved and LORE_LLM_PROVIDER is openai", () => {
    expect(contextModelOf({}, { LORE_LLM_PROVIDER: "openai" })).toEqual({
      provider: "openai",
      model: "",
    });
  });

  it("writes with vertex gemini-4-hydrogen when LORE_LLM_PROVIDER is ollama, which the builder cannot write with", () => {
    expect(contextModelOf({}, { LORE_LLM_PROVIDER: "ollama" })).toEqual({
      provider: "vertex",
      model: "gemini-4-hydrogen",
    });
  });

  it("writes with vertex gemini-4-hydrogen when neither the settings nor the env name a provider", () => {
    expect(contextModelOf({}, {})).toEqual({
      provider: "vertex",
      model: "gemini-4-hydrogen",
    });
  });
});

describe("contextSettingError", () => {
  it("keeps a blank model for the saved provider openai, so the process's LORE_FACT_MODEL answers", () => {
    expect(contextModelOf({ context_llm_provider: "openai" }, {})).toEqual({
      provider: "openai",
      model: "",
    });
  });

  it("refuses a context_llm_provider of ollama", () => {
    expect(contextSettingError("context_llm_provider", "ollama")).toBe(
      "context_llm_provider must be off, vertex, anthropic or openai",
    );
  });

  it("accepts openai, vertex and a blank provider, and leaves every other key alone", () => {
    expect([
      contextSettingError("context_llm_provider", "openai"),
      contextSettingError("context_llm_provider", "vertex"),
      contextSettingError("context_llm_provider", ""),
      contextSettingError("context_llm_model", "gemini-4-hydrogen"),
      contextSettingError("api_url", "anything"),
    ]).toEqual([null, null, null, null, null]);
  });
});
