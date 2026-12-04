import type {
  KnowledgeHit,
  KnowledgeKind,
  KnowledgeLayer,
} from "@re-cinq/lore-shared/project/knowledge/knowledge-port.js";
import { utopiaDocuments } from "@re-cinq/lore-shared/project/knowledge/context-assembly-utopia-documents.js";

const DOCUMENT_TYPES = new Set(["spec", "adr", "doc"]);
const MAX_WINDOW = 50;

interface DocsSearch {
  repo: string;
  query: string;
  limit: number;
}

/** The repo's `docs` documents for a query, one passage per document, in the route's result shape; null when the layer holds no documents of the repo, or cannot tell because the repo's settings cannot be read (as before the knowledge port). A search that fails still rejects. */
export async function searchDocs(
  knowledge: KnowledgeLayer,
  { repo, query, limit }: DocsSearch,
) {
  const held = await knowledge
    .holds({ repo }, ["docs"])
    .catch((): KnowledgeKind[] => []);

  if (!held.includes("docs")) {
    return null;
  }
  const answer = await knowledge.search({ repo }, query, {
    kinds: ["docs"],
    window: { topK: MAX_WINDOW, offset: 0 },
  });

  return answer.status === "ok" ? passagesOf(answer.hits, limit) : null;
}

function passagesOf(hits: KnowledgeHit[], limit: number) {
  return utopiaDocuments(hits, { types: DOCUMENT_TYPES, limit }).map(
    (document) => ({
      content: document.text,
      score: document.score ?? 0,
      source_path: document.source_path ?? null,
      backend: "utopia" as const,
    }),
  );
}
