// What a `cross_repo` section keeps of the repos linked in settings, whichever store answered them. Pure: value in, value out.

import type { SourceItem } from "./context-assembly-format.js";
import { mkItem } from "./context-assembly-items.js";
import type { KnowledgeHit } from "./knowledge-port.js";

export const LINKED_REPO_LIMIT = 5;

/** Each linked repo's items tagged with that repo, interleaved by rank since one repo's scores say nothing about another's, the first five kept. The tag lets the assembled block say where borrowed context came from. Linking is an explicit opt-in, so no transfer score filters it. */
export function linkedRepoItems(
  perRepo: { repo: string; documents: SourceItem[] }[],
): SourceItem[] {
  const tagged = perRepo.map(({ repo, documents }) =>
    documents.map((document) => ({ ...document, repo })),
  );
  const depth = Math.max(0, ...tagged.map((documents) => documents.length));

  return Array.from({ length: depth }, (_, rank) =>
    tagged.flatMap((documents) => documents.slice(rank, rank + 1)),
  )
    .flat()
    .slice(0, LINKED_REPO_LIMIT);
}

/** A linked base's documents: its first hit per distinct key in score order, a hit with no key standing alone, at most LINKED_REPO_LIMIT. A base's hits carry no kind, so each is kept as a `doc`. */
export function baseDocuments(hits: KnowledgeHit[]): SourceItem[] {
  const best = new Map<string, KnowledgeHit>();

  for (const hit of hits) {
    const document = hit.key ?? hit.text;

    if (!best.has(document)) {
      best.set(document, hit);
    }
  }

  return [...best.values()].slice(0, LINKED_REPO_LIMIT).map((hit) =>
    mkItem(hit.text, {
      content_type: "doc",
      ...(hit.key ? { source_path: hit.key } : {}),
    }),
  );
}
