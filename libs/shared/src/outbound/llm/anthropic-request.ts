/** Builds the Anthropic Messages request bodies (system + tool cache breakpoints included) so the provider class only orchestrates the call and its accounting. */

import type Anthropic from "@anthropic-ai/sdk";
import type { LlmToolRequest } from "./llm-provider.js";
import { getCacheControl } from "./prompt-cache.js";
import { enforceTrue } from "../../lib/enforce.js";

const DEFAULT_MAX_TOKENS = 8192;

export function buildCacheableSystem(
  systemPrompt: string,
  jobName?: string,
): Anthropic.TextBlockParam[] {
  return [
    {
      type: "text",
      text: systemPrompt,
      cache_control: getCacheControl(jobName),
    },
  ];
}

export function buildCacheableTools(
  toolName: string,
  toolDescription: string,
  toolSchema: Anthropic.Tool.InputSchema,
  jobName?: string,
): Anthropic.Tool[] {
  return [
    {
      name: toolName,
      description: toolDescription,
      input_schema: toolSchema,
      cache_control: getCacheControl(jobName),
    },
  ];
}

/** The single tool this request forces, built with a cache breakpoint of its own so a schema edit busts the tool cache without touching the system cache. */
export function toolsFor(req: LlmToolRequest): Anthropic.Tool[] {
  return buildCacheableTools(
    req.toolName,
    req.toolDescription,
    req.toolSchema as Anthropic.Tool.InputSchema,
    req.jobName,
  );
}

/** The shape every completion needs before the modality-specific extras are layered on. */
interface PromptRequest {
  prompt: string;
  systemPrompt?: string;
  jobName?: string;
  maxTokens?: number;
}

export function completionParams(
  req: PromptRequest,
  model: string,
): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model,
    max_tokens: resolveMaxTokens(req),
    ...systemParam(req.systemPrompt, req.jobName),
    messages: [{ role: "user", content: req.prompt }],
  };
}

function resolveMaxTokens(req: { maxTokens?: number }): number {
  return req.maxTokens || DEFAULT_MAX_TOKENS;
}

function systemParam(
  systemPrompt: string | undefined,
  jobName: string | undefined,
): { system?: Anthropic.TextBlockParam[] } {
  return systemPrompt
    ? { system: buildCacheableSystem(systemPrompt, jobName) }
    : {};
}

const REFUSES_FORCED_TOOL = /claude-[a-z]+-5(?:[-@.]|$)/;

export function toolCallParams(
  req: LlmToolRequest,
  model: string,
  tools: Anthropic.Tool[],
): Anthropic.MessageCreateParamsNonStreaming {
  return {
    ...completionParams(
      { ...req, systemPrompt: toolCallSystem(req, model) },
      model,
    ),
    tools,
    tool_choice: REFUSES_FORCED_TOOL.test(model)
      ? { type: "auto" }
      : { type: "tool", name: req.toolName },
  };
}

/** The system prompt a tool call sends: the request's own, or for a model offered the tool instead of forced to it, that prompt ending in the instruction to answer through the tool. */
export function toolCallSystem(
  req: LlmToolRequest,
  model: string,
): string | undefined {
  return REFUSES_FORCED_TOOL.test(model)
    ? toolOnlySystem(req)
    : req.systemPrompt;
}

interface ReplyBlock {
  type: string;
  name?: string;
  input?: unknown;
  text?: string;
}

interface ToolReply {
  stop_reason: string | null;
  content: readonly ReplyBlock[];
}

/** The input of the reply's call to the requested tool; a reply that does not call it fails with the stop reason and whatever the model wrote instead, since an offered tool can be skipped. */
export function toolCallInput<T>(reply: ToolReply, toolName: string): T {
  const { content, stop_reason } = reply;
  const call = content.find(
    (block) => block.type === "tool_use" && block.name === toolName,
  );
  const written = content
    .flatMap((block) =>
      block.type === "text" && block.text ? [block.text] : [],
    )
    .join("\n");
  const instead = written ? `: ${JSON.stringify(written)}` : "";

  enforceTrue(
    call !== undefined,
    Error,
    `No ${toolName} tool call in response (stop_reason: ${stop_reason})${instead}`,
  );

  return call.input as T;
}

/** The Claude 5 models answer 400 to a forced tool_choice, so they are told to answer through the tool; the provider still fails a reply with no tool_use block. */
function toolOnlySystem(req: LlmToolRequest): string {
  const instruction = `Answer only by calling the ${req.toolName} tool.`;

  return req.systemPrompt
    ? `${req.systemPrompt}\n\n${instruction}`
    : instruction;
}
