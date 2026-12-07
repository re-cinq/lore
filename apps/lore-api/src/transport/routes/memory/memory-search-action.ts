import type { Pool } from "pg";
import { getQueryEmbedding } from "@re-cinq/lore-server-core/platform/db.js";
import { isMemoryDbAvailable } from "@re-cinq/lore-server-core/features/memory/memory.js";
import { searchMemoryFile } from "@re-cinq/lore-server-core/features/memory/memory-file.js";
import { repoContextSettings } from "@re-cinq/lore-server-core/features/context/cross-repo.js";
import {
  searchMemories,
  type MemorySearchResult,
} from "@re-cinq/lore-shared/project/knowledge/memory-search.js";
import {
  projectBackend,
  resolveBackend,
  searchBackend,
  type KnowledgeBackend,
} from "@re-cinq/lore-shared/knowledge-backend.js";
import type { KnowledgeLayer } from "@re-cinq/lore-shared/project/knowledge/knowledge-port.js";
import { searchLayerMemories } from "@re-cinq/lore-shared/project/knowledge/memory-search-layer.js";
import type { MemorySearchBody } from "./memory.js";

/** Lore's hits as they always were for a Lore search; for utopia or both, `{results, notes}`: the knowledge layer's hits, or the note that it has none. A repo pinned to a store in settings.knowledge_layer (else settings.context_backend) is honoured when the search names none. Which repos the caller may read is checked at the route; the layer searches the repo the search names (or none) and the org's own store. */
export async function searchAction(
  pool: Pool | null,
  body: MemorySearchBody,
  knowledgeOf: (pool: Pool | null) => KnowledgeLayer | null,
  readable: string[] | null = null,
): Promise<object> {
  const settings = await repoContextSettings(pool, body.repo);
  const backend = resolveBackend(body.backend, projectBackend(settings));

  if (backend !== "utopia") {
    await getQueryEmbedding(body.query);
  }

  if (backend === "lore") {
    return searchLoreMemories(pool, body, readable);
  }

  return searchWithUtopia(pool, body, backend, {
    knowledge: knowledgeOf(pool),
    readable,
  });
}

interface SearchSources {
  knowledge: KnowledgeLayer | null;
  readable: string[] | null;
}

async function searchWithUtopia(
  pool: Pool | null,
  body: MemorySearchBody,
  backend: KnowledgeBackend,
  sources: SearchSources,
): Promise<object> {
  const arm = layerMemoryArm(sources.knowledge, body);
  const utopiaHits = arm ? await arm() : null;
  const { results, notes } = await searchBackend<object>(
    backend,
    "search_memory",
    () => searchLabelled(pool, body, sources.readable),
    utopiaHits ? async () => utopiaHits : null,
  );

  return { results, notes };
}

/** The layer's arm when the deployment has one and the memory DB holds where its stores are; its null answer means no store holds a memory kind yet. */
function layerMemoryArm(
  knowledge: KnowledgeLayer | null,
  body: MemorySearchBody,
): (() => Promise<MemorySearchResult[] | null>) | null {
  if (!knowledge || !isMemoryDbAvailable()) {
    return null;
  }

  return () =>
    searchLayerMemories(knowledge, {
      query: body.query,
      agentId: body.agent_id,
      repo: body.repo,
      limit: body.limit || 10,
    });
}

/** Lore's hits labelled with their store, for an answer that also holds Utopia's. */
async function searchLabelled(
  pool: Pool | null,
  body: MemorySearchBody,
  readable: string[] | null,
): Promise<object[]> {
  const hits = await searchLoreMemories(pool, body, readable);

  return hits.map((hit) => ({ ...hit, backend: "lore" }));
}

async function searchLoreMemories(
  pool: Pool | null,
  body: MemorySearchBody,
  readable: string[] | null,
): Promise<object[]> {
  return isMemoryDbAvailable()
    ? searchMemories(pool!, body.query, {
        agentId: body.agent_id,
        actorId: body.actor_id,
        poolName: body.pool_name,
        limit: body.limit || 10,
        includeInvalidated: body.include_invalidated,
        graphAugment: body.graph_augment,
        ...(readable ? { readableRepos: readable } : {}),
      })
    : searchMemoryFile(body.query, body.agent_id, body.limit || 10);
}
