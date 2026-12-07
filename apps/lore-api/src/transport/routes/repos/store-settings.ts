// The settings that name a repository's store: the older `context_backend` and its knowledge layer (#4100), each refused with 400 before any write when it names something else.

import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import {
  KnowledgeBackendSchema,
  KnowledgeLayerNameSchema,
} from "@re-cinq/lore-shared/knowledge-backend.js";

interface StoreSettings {
  context_backend?: unknown;
  knowledge_layer?: unknown;
}

/** `context_backend` is lore, utopia or both; `knowledge_layer` lore or utopia, since both is no layer, or null, which takes the repo's layer back to the install's. */
export function enforceStoreSettingsValid(settings?: StoreSettings): void {
  const contextBackend = KnowledgeBackendSchema.optional();
  const knowledgeLayer = KnowledgeLayerNameSchema.nullable().optional();

  enforceTrue(
    contextBackend.safeParse(settings?.context_backend).success,
    apiError(400),
    "context_backend must be lore, utopia or both",
  );
  enforceTrue(
    knowledgeLayer.safeParse(settings?.knowledge_layer).success,
    apiError(400),
    "knowledge_layer must be lore, utopia or null",
  );
}
