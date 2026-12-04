import { describe, it, expect } from "vitest";
import type { KnowledgeHit } from "@re-cinq/lore-shared/project/knowledge/knowledge-port.js";
import { ticketHitsOf } from "./ticket-hits.js";

const hit = (overrides: Partial<KnowledgeHit>): KnowledgeHit => ({
  kind: "issues",
  key: "issue:12",
  text: "Issue: #12 in re-cinq/lore",
  score: 0.5,
  seq: 0,
  ...overrides,
});

describe("ticketHitsOf", () => {
  it("returns issue #12 first for a query matching its title", () => {
    const hits = [
      hit({ key: "issue:3", score: 0.2, text: "unrelated" }),
      hit({ key: "issue:12", score: 0.9, text: "Search tickets" }),
    ];

    expect(ticketHitsOf(hits)).toEqual([
      { number: 12, score: 0.9, excerpt: "Search tickets" },
      { number: 3, score: 0.2, excerpt: "unrelated" },
    ]);
  });

  it("returns issue #12 once, with the text of its best-scoring chunk", () => {
    const hits = [
      hit({ score: 0.3, seq: 1, text: "body tail" }),
      hit({ score: 0.8, seq: 0, text: "title chunk" }),
    ];

    expect(ticketHitsOf(hits)).toEqual([
      { number: 12, score: 0.8, excerpt: "title chunk" },
    ]);
  });

  it("returns nothing for issue items of the coverage kind and pull request hits", () => {
    const hits = [
      hit({ kind: "coverage" }),
      hit({ key: "pr:12" }),
      hit({ key: null }),
    ];

    expect(ticketHitsOf(hits)).toEqual([]);
  });

  it("cuts an excerpt of 400 characters to 280 ending in an ellipsis", () => {
    const [ticket] = ticketHitsOf([hit({ text: "x".repeat(400) })]);

    expect(ticket?.excerpt).toBe(`${"x".repeat(279)}…`);
  });
});
