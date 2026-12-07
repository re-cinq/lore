import {
  KnowledgeBackendSchema,
  type KnowledgeBackend,
} from "@re-cinq/lore-shared/knowledge-backend.js";

// Optional, not defaulted: an unset backend lets the API apply the repo's knowledge layer (settings.knowledge_layer, else settings.context_backend) before the install's default: LORE_KNOWLEDGE_LAYER, else Utopia where it is configured, else Lore's own store.
export const backendParam = KnowledgeBackendSchema.optional().describe(
  "lore, utopia, or both — compare Lore's stores with Utopia; unset, the repo's knowledge layer, else the install's default.",
);

/** Only the API reads Utopia; a search the adapter answers offline reads Lore alone, so it refuses a Utopia read rather than answer it with Lore's data. */
export function readsUtopia(
  backend: KnowledgeBackend | undefined,
): backend is "utopia" | "both" {
  return backend === "utopia" || backend === "both";
}

export function backendNeedsApi(backend: KnowledgeBackend): string {
  return `backend ${backend} is answered by the Lore API only; set LORE_API_URL. The offline search reads Lore's stores alone.`;
}
