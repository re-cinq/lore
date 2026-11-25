// The Utopia arm's `code` section (specs/utopia-graph-mirror FR13.8): the `code:` hits of the shared search, of the repo's `test-coverage` source, one item per source file. The `coupling` section reads the trace port instead, as under every store.

import type { SearchHit } from "../../../domain/utopia/read-shapes.js";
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

/** The coverage source's items for a section, one per external id in the rank of its best hit, scored so the best is 1. */
export async function coverageItems(
  hits: SearchHit[],
  coverageSourceId: string,
  section: CoverageSection,
): Promise<SourceItem[]> {
  const byId = hitsById(hits, coverageSourceId, section.prefixes);

  return normalizeScores(
    [...byId]
      .slice(0, section.limit)
      .map(([id, chunks]) => toItem(id, chunks, section)),
  );
}

/** The section's hits of the coverage source by external id, in the rank of each id's first hit. */
function hitsById(
  hits: SearchHit[],
  coverageSourceId: string,
  prefixes: readonly string[],
): Map<string, SearchHit[]> {
  const byId = new Map<string, SearchHit[]>();

  for (const hit of hits) {
    const id = hit.sourceId === coverageSourceId ? hit.externalId : null;

    if (id && prefixes.some((prefix) => id.startsWith(prefix))) {
      byId.set(id, [...(byId.get(id) ?? []), hit]);
    }
  }

  return byId;
}

function toItem(
  externalId: string,
  chunks: SearchHit[],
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
