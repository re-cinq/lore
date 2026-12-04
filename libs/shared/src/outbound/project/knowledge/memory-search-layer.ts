// Memory search through the knowledge layer (specs/utopia-graph-mirror FR16.11): the repository's store when the search names one, and the org's own store, each searched for its memories and episodes, the hits ranked together. A search without a repository reads the org's store alone. Reads only: a store that holds no memory kind is skipped, never set up.

import type {
  KnowledgeKind,
  KnowledgeLayer,
  KnowledgeScope,
} from "./knowledge-port.js";
import type { MemorySearchResult } from "./memory-search.js";
import {
  normalizeHitScores,
  utopiaMemoryHits,
} from "./memory-search-utopia.js";

export interface LayerMemoryQuery {
  query: string;
  agentId?: string;
  repo?: string;
  limit: number;
  /** Rank the repository's hits ahead of the org's whatever their scores, for a reader that wants the repo's own memories first. */
  repoFirst?: boolean;
}

const MEMORY_KINDS: readonly KnowledgeKind[] = ["memories", "episodes"];
const PAGE = { topK: 50, offset: 0 };

interface ScopeHits {
  own: boolean;
  store: string;
  hits: MemorySearchResult[];
}

/** The hits of the repo's store (when the search names a repo) and the org's, best first, cut to the limit; null when neither holds a memory kind yet, so the caller says the layer has no reader rather than answering an empty store. */
export async function searchLayerMemories(
  layer: KnowledgeLayer,
  asked: LayerMemoryQuery,
): Promise<MemorySearchResult[] | null> {
  const scopes: KnowledgeScope[] = asked.repo
    ? [{ repo: asked.repo }, { org: true }]
    : [{ org: true }];
  const searched = await Promise.all(
    scopes.map((scope) => searchScope(layer, scope, asked)),
  );
  const held = searched.filter((scope): scope is ScopeHits => scope !== null);

  return held.length === 0 ? null : rankedHits(distinctStores(held), asked);
}

/** A repository whose store is the org's own is one store: its hits count once, as the repository's, and two stores' hits are never merged. */
function distinctStores(searched: ScopeHits[]): ScopeHits[] {
  return searched.filter(
    (scope) =>
      scope.own ||
      !searched.some((other) => other.own && other.store === scope.store),
  );
}

/** One scope's memory hits; null when it holds no memory kind. */
async function searchScope(
  layer: KnowledgeLayer,
  scope: KnowledgeScope,
  asked: LayerMemoryQuery,
): Promise<ScopeHits | null> {
  const answer = await layer.search(scope, asked.query, {
    kinds: MEMORY_KINDS,
    window: PAGE,
  });
  const filter = { agentId: asked.agentId, limit: asked.limit };

  return answer.status === "ok"
    ? {
        own: "repo" in scope,
        store: answer.store,
        hits: utopiaMemoryHits(answer.hits, filter),
      }
    : null;
}

/** The stores' hits ranked together by the layer's own scores (the repo's ahead of the rest when asked), cut to the limit, and only then scaled so the best is 1. */
function rankedHits(
  searched: ScopeHits[],
  asked: LayerMemoryQuery,
): MemorySearchResult[] {
  const byScore = (a: MemorySearchResult, b: MemorySearchResult) =>
    b.score - a.score;
  const first = (scope: ScopeHits) => Boolean(asked.repoFirst) && scope.own;
  const ranked = searched.flatMap((scope) =>
    first(scope) ? [...scope.hits].sort(byScore) : [],
  );
  const rest = searched.flatMap((scope) => (first(scope) ? [] : scope.hits));

  return normalizeHitScores(
    [...ranked, ...rest.sort(byScore)].slice(0, asked.limit),
  );
}
