// The deployment's knowledge layer for the routes and the context assembly: Utopia where the deployment has a Utopia reader, else none. Every scope is answered by this one layer, the org's own store (memory search without a repository) included; which layer a project uses can become a setting later.

import type { Pool } from "pg";
import type { UtopiaEnv } from "@re-cinq/lore-shared/utopia/utopia-client.js";
import { utopiaReadsFrom } from "@re-cinq/lore-shared/utopia/utopia-reads.js";
import type { KnowledgeLayer } from "@re-cinq/lore-shared/project/knowledge/knowledge-port.js";
import { utopiaKnowledge } from "@re-cinq/lore-shared/project/knowledge/knowledge-utopia.js";
import { utopiaSourceLocator } from "../utopia/knowledge-sources.js";

/** Null without a database to find the layer's stores in, or without a Utopia reader. */
export function knowledgeLayerFor(
  pool: Pool | null,
  env: UtopiaEnv = process.env,
): KnowledgeLayer | null {
  const reads = utopiaReadsFrom(env);

  return pool && reads
    ? utopiaKnowledge(reads, utopiaSourceLocator(pool, env))
    : null;
}
