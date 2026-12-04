// The knowledge-layer arm's `code` section (specs/utopia-graph-mirror FR13.8): the `code:` hits of the shared search, of the repo's `coverage` kind (Utopia's `test-coverage` source), one item per source file. The `coupling` section reads the trace port instead, as under every store.

import type { KnowledgeHit } from "./knowledge-port.js";
import type { SourceItem } from "./context-assembly-format.js";
import { ITEM_LIMITS } from "./context-assembly-fetchers-content.js";
import { coverageText } from "./context-assembly-utopia-coverage-text.js";
import { mkItem, normalizeScores } from "./context-assembly-items.js";

export interface CoverageSection {
  prefixes: readonly string[];
  contentType: "code";
  limit: number;
}

export const COVERAGE_SECTIONS: Partial<Record<string, CoverageSection>> = {
  code: { prefixes: ["code:"], contentType: "code", limit: ITEM_LIMITS.code },
};

/** The coverage kind's items for a section, one per key in the rank of its best hit, scored so the best is 1. */
export async function coverageItems(
  hits: KnowledgeHit[],
  section: CoverageSection,
): Promise<SourceItem[]> {
  const byId = hitsById(hits, section.prefixes);

  return normalizeScores(
    [...byId]
      .slice(0, section.limit)
      .map(([id, chunks]) => toItem(id, chunks, section)),
  );
}

/** The section's hits of the coverage kind by key, in the rank of each key's first hit. */
function hitsById(
  hits: KnowledgeHit[],
  prefixes: readonly string[],
): Map<string, KnowledgeHit[]> {
  const byId = new Map<string, KnowledgeHit[]>();

  for (const hit of hits) {
    const id = hit.kind === "coverage" ? hit.key : null;

    if (id && prefixes.some((prefix) => id.startsWith(prefix))) {
      byId.set(id, [...(byId.get(id) ?? []), hit]);
    }
  }

  return byId;
}

function toItem(
  externalId: string,
  chunks: KnowledgeHit[],
  section: CoverageSection,
): SourceItem {
  const texts = chunks.map((chunk) => coverageText(externalId, chunk.text));

  return mkItem([...new Set(texts)].join("\n"), {
    source_path: pathOf(externalId),
    content_type: section.contentType,
    score: Math.max(...chunks.map((chunk) => chunk.score)),
  });
}

/** `code:src/a.ts.2`, a part of a split item, is its file `src/a.ts`. */
function pathOf(externalId: string): string {
  return externalId.slice(externalId.indexOf(":") + 1).replace(/(\.\d+)+$/, "");
}
