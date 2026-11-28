import { describe, expect, it } from "vitest";
import {
  toolCallInput,
  toolCallParams,
  toolCallSystem,
  toolsFor,
} from "./anthropic-request.js";
import type { LlmToolRequest } from "./llm-provider.js";

const request: LlmToolRequest = {
  prompt: "Describe the pull request.",
  systemPrompt: "You write pull request descriptions.",
  toolName: "pull_request_description",
  toolDescription: "The title and description.",
  toolSchema: { type: "object", properties: { title: { type: "string" } } },
};

function paramsFor(model: string) {
  return toolCallParams(request, model, toolsFor(request));
}

describe("toolCallParams", () => {
  it("forces the pull_request_description tool for claude-haiku-4-5", () => {
    expect(paramsFor("claude-haiku-4-5")).toMatchObject({
      tool_choice: { type: "tool", name: "pull_request_description" },
      system: [{ text: "You write pull request descriptions." }],
    });
  });

  it("forces the tool for claude-sonnet-4-5, whose id ends in -5", () => {
    expect(paramsFor("claude-sonnet-4-5").tool_choice).toEqual({
      type: "tool",
      name: "pull_request_description",
    });
  });

  it.each([
    "claude-sonnet-5-5",
    "claude-opus-5-5",
    "claude-haiku-5-5",
    "claude-fable-5",
    "claude-sonnet-5-5@20261101",
    "claude-fable-5.1",
  ])(
    "offers the tool with tool_choice auto for %s, which refuses a forced choice",
    (model) => {
      expect(paramsFor(model).tool_choice).toEqual({ type: "auto" });
    },
  );

  it("tells claude-sonnet-5-5 in the system prompt to answer only through pull_request_description", () => {
    expect(paramsFor("claude-sonnet-5-5").system).toMatchObject([
      {
        text: "You write pull request descriptions.\n\nAnswer only by calling the pull_request_description tool.",
      },
    ]);
  });

  it("gives claude-sonnet-5-5 the tool instruction as the whole system prompt when the request has none", () => {
    const params = toolCallParams(
      { ...request, systemPrompt: undefined },
      "claude-sonnet-5-5",
      toolsFor(request),
    );

    expect(params.system).toMatchObject([
      { text: "Answer only by calling the pull_request_description tool." },
    ]);
  });
});

describe("toolCallInput", () => {
  it("returns the input of the pull_request_description call when the reply also calls another tool first", () => {
    const reply = {
      stop_reason: "tool_use",
      content: [
        { type: "tool_use", name: "search", input: { q: "price" } },
        {
          type: "tool_use",
          name: "pull_request_description",
          input: { title: "Document the price fields" },
        },
      ],
    };

    expect(toolCallInput(reply, "pull_request_description")).toEqual({
      title: "Document the price fields",
    });
  });

  it("fails with the model's text and stop reason end_turn when the reply calls no pull_request_description tool", () => {
    const reply = {
      stop_reason: "end_turn",
      content: [
        { type: "text", text: "Here is a title: Document the price fields" },
        { type: "tool_use", name: "search", input: {} },
      ],
    };

    expect(() => toolCallInput(reply, "pull_request_description")).toThrow(
      new Error(
        'No pull_request_description tool call in response (stop_reason: end_turn): "Here is a title: Document the price fields"',
      ),
    );
  });

  it("fails with only pull_request_description and stop reason max_tokens when the reply has no text", () => {
    const reply = { stop_reason: "max_tokens", content: [] };

    expect(() => toolCallInput(reply, "pull_request_description")).toThrow(
      new Error(
        "No pull_request_description tool call in response (stop_reason: max_tokens)",
      ),
    );
  });

  it("joins the reply's two text blocks, first and second, with a newline in the error", () => {
    const reply = {
      stop_reason: "end_turn",
      content: [
        { type: "text", text: "first" },
        { type: "text", text: "second" },
      ],
    };

    expect(() => toolCallInput(reply, "pull_request_description")).toThrow(
      new Error(
        'No pull_request_description tool call in response (stop_reason: end_turn): "first\\nsecond"',
      ),
    );
  });
});

describe("toolCallSystem", () => {
  it("adds the tool instruction for claude-sonnet-5-5 and keeps the request's own prompt for claude-haiku-4-5", () => {
    expect({
      sonnet: toolCallSystem(request, "claude-sonnet-5-5"),
      haiku: toolCallSystem(request, "claude-haiku-4-5"),
    }).toEqual({
      sonnet:
        "You write pull request descriptions.\n\nAnswer only by calling the pull_request_description tool.",
      haiku: "You write pull request descriptions.",
    });
  });
});
