import type { KnowledgeHit } from "@re-cinq/lore-shared/project/knowledge/knowledge-port.js";

export interface TicketHit {
  number: number;
  score: number;
  excerpt: string;
}

const ISSUE_ID = /^issue:(\d+)$/;
const EXCERPT_LENGTH = 280;

/** The issues the hits of the repo's `issues` kind name, one per issue at its best-scoring chunk, best first. The `coverage` kind carries `issue:` items too, so the kind decides, not the key. */
export function ticketHitsOf(hits: readonly KnowledgeHit[]): TicketHit[] {
  const best = new Map<number, TicketHit>();

  for (const hit of hits.filter((h) => h.kind === "issues")) {
    const number = issueNumberOf(hit.key);
    const held = number === null ? undefined : best.get(number);

    if (number !== null && (!held || hit.score > held.score)) {
      best.set(number, {
        number,
        score: hit.score,
        excerpt: excerptOf(hit.text),
      });
    }
  }

  return [...best.values()].sort((a, b) => b.score - a.score);
}

function issueNumberOf(key: string | null): number | null {
  const match = key?.match(ISSUE_ID);

  return match ? Number(match[1]) : null;
}

function excerptOf(text: string): string {
  const trimmed = text.trim();

  return trimmed.length > EXCERPT_LENGTH
    ? `${trimmed.slice(0, EXCERPT_LENGTH - 1)}…`
    : trimmed;
}
