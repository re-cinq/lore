// The vendor-neutral embedding entry point: delegates to the configured `EmbeddingProvider` and degrades to null when it throws, so callers fall back to keyword-only search.

import {
  embeddingHealth,
  recordEmbeddingOutcome,
  type EmbeddingHealth,
} from "./embedding-health.js";
import type { EmbeddingProvider } from "./embedding-provider.js";
import { Embeddings } from "./embeddings.js";

export {
  EMBEDDER_DEGRADED_AFTER,
  embedderDegraded,
  embeddingHealth,
  recordEmbeddingOutcome,
  resetEmbeddingHealth,
  type EmbeddingHealth,
  type EmbeddingOutcome,
} from "./embedding-health.js";

export async function getQueryEmbedding(
  query: string,
): Promise<number[] | null> {
  const [embedding] = await getQueryEmbeddings([query]);

  return embedding;
}

/** One vector per text, in input order, from as few provider calls as its request ceilings allow; a text whose batch failed gets null. A spec with hundreds of statements embedded one call at a time outran its station's 10-minute deadline (re-cinq/Otto, 2026-09-28). */
export async function getQueryEmbeddings(
  texts: string[],
): Promise<Array<number[] | null>> {
  if (texts.length === 0) {
    return [];
  }

  try {
    return await Embeddings.instance.embed(texts);
  } catch (err) {
    console.error("[embeddings] embedding provider error:", err);
    recordEmbeddingOutcome({ ok: false, status: null });

    return texts.map(() => null);
  }
}

/** What `/healthz` shows of the embedder: its health, whether the install configured one, and the search mode that follows. */
export interface EmbeddingReport extends EmbeddingHealth {
  configured: boolean;
  /** `keyword` when no embedder is configured; `hybrid` (vectors and keywords) otherwise, also while a configured embedder is failing. */
  mode: "hybrid" | "keyword";
}

export function embeddingReport(): EmbeddingReport {
  const configured = activeProvider()?.configured ?? true;

  return {
    ...embeddingHealth(),
    configured,
    mode: configured ? "hybrid" : "keyword",
  };
}

/** One line for a service's start: the mode an operator chose, said once, not as a warning on every search. */
export function embeddingsStartLine(): string {
  const provider = activeProvider();

  if (!provider) {
    return "embeddings: the configured provider could not be built";
  }

  return provider.configured
    ? `embeddings: ${provider.vendor} ${provider.model}`
    : "embeddings: not configured, search is by keywords";
}

/** Null when the provider cannot be built (an unknown `LORE_EMBEDDING_PROVIDER`): that is a fault the first embedding call reports, so it reads as configured. */
function activeProvider(): EmbeddingProvider | null {
  try {
    return Embeddings.instance;
  } catch {
    return null;
  }
}
