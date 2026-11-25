// What a generateContent answer holds: its text, or the reason it holds none, and its token counts.

import { enforceTrue } from "../../lib/enforce.js";

interface GeminiUsageMetadata {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
}

export interface GeminiResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> };
    finishReason?: string;
  }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: GeminiUsageMetadata;
}

/** The text of the first candidate; a response with none is an error naming why (a block, a stop reason), never an empty string a caller would hand on as a block. */
export function textFromResponse(response: GeminiResponse): string {
  const text = candidateParts(response)?.[0]?.text;

  enforceTrue(
    text !== undefined,
    Error,
    `Gemini returned no text (${noTextReason(response)})`,
  );

  return text;
}

function noTextReason(response: GeminiResponse): string {
  const candidate = response.candidates?.[0];

  return (
    response.promptFeedback?.blockReason ??
    candidate?.finishReason ??
    "no candidate"
  );
}

function candidateParts(
  response: GeminiResponse,
): Array<{ text?: string }> | undefined {
  const candidate = response.candidates?.[0];

  return candidate?.content?.parts;
}

export function tokensFromResponse(response: GeminiResponse): {
  inputTokens: number;
  outputTokens: number;
} {
  return {
    inputTokens: response.usageMetadata?.promptTokenCount ?? 0,
    outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
  };
}

/** A JSON answer that stopped at the output limit is half an object; said here, so the caller is not left with the syntax error of parsing it. */
export function enforceWholeAnswer(
  response: GeminiResponse,
  maxTokens: number | undefined,
): void {
  const candidate = response.candidates?.[0];

  enforceTrue(
    candidate?.finishReason !== "MAX_TOKENS",
    Error,
    `Gemini's answer was cut off at ${outputLimit(maxTokens)}, so its JSON is incomplete; a thinking model spends that limit on reasoning too`,
  );
}

function outputLimit(maxTokens: number | undefined): string {
  return maxTokens === undefined
    ? "the model's own output limit"
    : `the output limit of ${maxTokens} tokens`;
}
