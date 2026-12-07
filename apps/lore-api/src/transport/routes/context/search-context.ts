import { z } from "zod";
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import {
  hybridSearch,
  type SearchResult,
} from "@re-cinq/lore-server-core/platform/db.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { readableReposOf, repoLevel } from "../../http/repo-guard.js";
import { clampedLimit } from "../common-schemas.js";
import {
  KnowledgeBackendSchema,
  projectBackend,
  resolveBackend,
  searchBackend,
} from "@re-cinq/lore-shared/knowledge-backend.js";
import { repoContextSettings } from "@re-cinq/lore-server-core/features/context/cross-repo.js";
import { noUtopiaReader } from "@re-cinq/lore-shared/knowledge-backend.js";
import { knowledgeLayerFor } from "../../../work/knowledge/knowledge-layer.js";
import { searchDocs } from "./search-context-layer.js";

// The corpus search behind `lore_search_context`. It lives here because the adapter holds no pool (ADR-032): without this route the tool's only path was a substring scan of the caller's local checkout, which answers nothing a natural-language question asks.
const SearchContextResultSchema = z.object({
  results: z.array(
    z.object({
      content: z.string(),
      score: z.number(),
      source_path: z.string().nullable(),
      /** Which store answered; present when Utopia is asked for. */
      backend: z.enum(["lore", "utopia"]).optional(),
    }),
  ),
  /** One line per store asked for that could not answer, e.g. "search_context: no Utopia reader yet"; absent for a Lore-only search. */
  notes: z.array(z.string()).optional(),
});

const SearchContextQuery = z.object({
  query: z.string().min(1),
  team: z.string().optional(),
  limit: clampedLimit.default(8),
  // Unset → the repo's settings.knowledge_layer (else settings.context_backend), then the install's default (resolveBackend), as context assembly and memory search choose.
  backend: KnowledgeBackendSchema.optional(),
  /** `owner/name`; names the repository whose documents the knowledge layer searches. */
  repo: z.string().optional(),
});

type SearchContextResult = z.infer<
  typeof SearchContextResultSchema
>["results"][number];

type SearchContextQuery = z.infer<typeof SearchContextQuery>;

const searchContextAuth = {
  ...bearerScope("read"),
  ...repoLevel("read", { from: "query", name: "repo" }),
  validate: { query: zodValidate(SearchContextQuery) },
};

export function searchContextRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: "/api/search-context",
    options: zodResponse(searchContextAuth, SearchContextResultSchema, {
      name: "SearchContextResults",
      description:
        "Hybrid vector + BM25 passages from the ingested corpus, highest-scoring first",
      errors: [400],
    }),
    handler: (request, h) => serveSearchContext(getPool(), request, h),
  };
}

async function serveSearchContext(
  pool: Pool | null,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const { results, notes } = await searchContextAnswer(
    pool,
    request.query as SearchContextQuery,
    readableReposOf(request),
  );

  return h.response(notes.length > 0 ? { results, notes } : { results });
}

async function searchContextAnswer(
  pool: Pool | null,
  { query, team, limit, repo, ...asked }: SearchContextQuery,
  readable: string[] | null,
) {
  const settings = await repoContextSettings(pool, repo);
  const backend = resolveBackend(asked.backend, projectBackend(settings));
  const docs = docsArm(pool, repo, { query, limit });
  const answer = await searchBackend(
    backend,
    "search_context",
    () => searchLoreArm({ query, team, limit, readable, backend }),
    docs && docs.search,
  );

  return docs?.unheld()
    ? { ...answer, notes: [...answer.notes, noUtopiaReader("search_context")] }
    : answer;
}

/** The repo's documents in the knowledge layer; a repo the layer holds no documents of answers none and the note that it has no reader, as one with no layer at all does. */
function docsArm(
  pool: Pool | null,
  repo: string | undefined,
  asked: { query: string; limit: number },
) {
  const knowledge = knowledgeLayerFor(pool);

  if (!knowledge || !repo) {
    return null;
  }
  let unheld = false;

  return {
    search: async () => {
      const found = await searchDocs(knowledge, { repo, ...asked });

      unheld = found === null;

      return found ?? [];
    },
    unheld: () => unheld,
  };
}

async function searchLoreArm(args: {
  query: string;
  team: string | undefined;
  limit: number;
  readable: string[] | null;
  backend: string;
}): Promise<SearchContextResult[]> {
  const { query, team, limit, readable, backend } = args;
  const found = await searchWithOrgSharedFallback(query, team, limit, readable);

  return found.map(backend === "both" ? labelledLore : toWire);
}

/** A provisioned team schema that matched nothing still leaves the org-wide corpus to try; only an org_shared miss is a real miss. */
async function searchWithOrgSharedFallback(
  query: string,
  team: string | undefined,
  limit: number,
  readable: string[] | null,
): Promise<SearchResult[]> {
  const schema = team || "org_shared";
  const results = await hybridSearch(query, schema, limit, readable);

  if (results.length > 0 || !team || team === "org_shared") {
    return results;
  }

  return hybridSearch(query, "org_shared", limit, readable);
}

function toWire(result: SearchResult): SearchContextResult {
  const filePath = result.metadata.file_path;

  return {
    content: result.content,
    // pg returns numeric as a STRING. Passed through, the wire says `score: "0.0163…"` while the schema promises a number, and the adapter's renderer calls .toFixed on it and throws.
    score: Number(result.rrf_score),
    source_path: typeof filePath === "string" ? filePath : null,
  };
}

function labelledLore(result: SearchResult): SearchContextResult {
  return { ...toWire(result), backend: "lore" };
}
