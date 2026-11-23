import { getQueryEmbedding } from "../../embeddings/embedding-service.js";
import { keyTermsQuery } from "../../../domain/key-terms.js";
import type { PgPool } from "../../memory-store.js";
import type { MemorySearchResult, SearchScope } from "./memory-search.js";
import {
  vectorSearchMemories,
  vectorSearchFacts,
  keywordSearchMemories,
  keywordSearchFacts,
  type RankedRow,
} from "./memory-search-queries.js";

/** Attempts a query embedding; an unavailable embedding yields no vector hits (keyword search still runs). */
export async function vectorSearchBoth(
  pool: PgPool,
  query: string,
  scope: SearchScope,
): Promise<[RankedRow[], RankedRow[]]> {
  const embedding = await getQueryEmbedding(query);

  if (!embedding) {
    return [[], []];
  }
  const embeddingStr = `[${embedding.join(",")}]`;

  return Promise.all([
    wantsKind(scope, "memory")
      ? vectorSearchMemories(pool, embeddingStr, scope)
      : [],
    wantsKind(scope, "fact", "episode")
      ? vectorSearchFacts(pool, embeddingStr, scope)
      : [],
  ]);
}

/** Keyword search always runs (fallback when embedding unavailable), on the query's distinctive terms rather than the sentence. */
export async function keywordSearchBoth(
  pool: PgPool,
  query: string,
  scope: SearchScope,
): Promise<[RankedRow[], RankedRow[]]> {
  const terms = keyTermsQuery(query);

  return Promise.all([
    wantsKind(scope, "memory") ? keywordSearchMemories(pool, terms, scope) : [],
    wantsKind(scope, "fact", "episode")
      ? keywordSearchFacts(pool, terms, scope)
      : [],
  ]);
}

function wantsKind(
  scope: SearchScope,
  ...kinds: MemorySearchResult["source"][]
): boolean {
  return (
    scope.sources === null || kinds.some((k) => scope.sources?.includes(k))
  );
}
