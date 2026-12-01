import { describe, expect, it } from "vitest";
import { loadAgentDefaults } from "./agent-defaults-files.js";

const ANCHOR_LINE_PATTERNS = [
  /(?:anchor|#Lnn)/i,
  /\bline\b/i,
  /\bassertion\b/i,
  /it\(\)/,
];

const REWRITE_SENTENCE_PATTERNS = [
  /\breplac/i,
  /\bremov/i,
  /\b(?:sentence|statement)\b/i,
  /\brewri/i,
  /\bappend/i,
];

describe("implementation-loop agent TRACEABILITY spec-link rules (FR6)", () => {
  it("tells loop-dod and loop-tdd-round that each anchor lands on the assertion or it() line and that replaced or removed tests rewrite the spec sentence instead of appending", () => {
    const prompts = new Map(
      loadAgentDefaults().map((def) => [def.name, def.prompt ?? ""]),
    );

    expect(
      Object.fromEntries(
        ["loop-dod", "loop-tdd-round"].map((name) => {
          const sentences = traceabilitySentences(prompts.get(name) ?? "");

          return [
            name,
            {
              anchorLineRule: sentences.some(isAnchorLineRule),
              rewriteSentenceRule: sentences.some(isRewriteSentenceRule),
            },
          ];
        }),
      ),
    ).toEqual({
      "loop-dod": { anchorLineRule: true, rewriteSentenceRule: true },
      "loop-tdd-round": { anchorLineRule: true, rewriteSentenceRule: true },
    });
  });
});

function traceabilitySentences(prompt: string): string[] {
  const match = prompt.match(
    /TRACEABILITY:\s*\n([\s\S]*?)(?=\n(?:RULES:|BEFORE YOU EDIT)|$)/,
  );
  const section = (match?.[1] ?? "").replace(/\s+/g, " ").trim();

  if (section.length === 0) {
    return [];
  }

  return section
    .split(/(?<=[.!?])\s+(?:- )?/)
    .map((sentence) => sentence.replace(/^- /, "").trim());
}

function isAnchorLineRule(sentence: string): boolean {
  return ANCHOR_LINE_PATTERNS.every((pattern) => pattern.test(sentence));
}

function isRewriteSentenceRule(sentence: string): boolean {
  return REWRITE_SENTENCE_PATTERNS.every((pattern) => pattern.test(sentence));
}
