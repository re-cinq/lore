// Memory search over Utopia: the knowledge layer's memory search (memory-search-layer.ts) through the Utopia adapter, its stores found in lore.utopia_memory_sources. Kept as one call for the memory-search tests that drive Utopia's reads and the source rows directly.

import type { Pool } from "pg";
import type { UtopiaEnv } from "@re-cinq/lore-shared/utopia/utopia-client.js";
import type { UtopiaReads } from "@re-cinq/lore-shared/utopia/utopia-reads.js";
import type { MemorySearchResult } from "@re-cinq/lore-shared/project/knowledge/memory-search.js";
import { utopiaKnowledge } from "@re-cinq/lore-shared/project/knowledge/knowledge-utopia.js";
import {
  searchLayerMemories,
  type LayerMemoryQuery,
} from "@re-cinq/lore-shared/project/knowledge/memory-search-layer.js";
import { utopiaSourceLocator } from "../knowledge-sources.js";

export type UtopiaMemoryQuery = LayerMemoryQuery;

/** The hits of the repo's base (when the search names a repo) and the org base, best first, cut to the limit; null when no base has a memory source yet. */
export function searchUtopiaMemories(
  pool: Pool,
  reads: UtopiaReads,
  asked: UtopiaMemoryQuery,
  env: UtopiaEnv = process.env,
): Promise<MemorySearchResult[] | null> {
  return searchLayerMemories(
    utopiaKnowledge(reads, utopiaSourceLocator(pool, env)),
    asked,
  );
}
