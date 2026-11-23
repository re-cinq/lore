import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { REF_REPO_PATTERN } from "@re-cinq/lore-shared/utopia/memory-documents.js";
import { zodResponse } from "../../http/zod-response.js";
import { bearerScope } from "../../http/bearer-scope.js";
import {
  readableReposOf,
  repoLevel,
  SPANS_REPOS,
} from "../../http/repo-guard.js";
import { zodValidate } from "../../http/zod-validate.js";
import {
  MemorySearchQuery,
  MemoriesQuery,
  MemorySearchSchema,
  MemoryListSchema,
} from "./memory-browse-schemas.js";
import { withPool } from "../with-pool.js";

// Lexical + listing reads over memories/facts — the search-and-list half of memory browse.

// Lexical (ts_rank), not semantic — embedding search is `lore_search_memory` via POST /api/memory.
const MEMORY_MATCH_SQL = `SELECT key, substring(value, 1, 300) as value, agent_id,
                ts_rank(to_tsvector('english', value), plainto_tsquery($1)) as score,
                'memory' as source,
                repo
           FROM memory.memories
          WHERE is_deleted = FALSE
            AND (expires_at IS NULL OR expires_at > now())
            AND to_tsvector('english', value) @@ plainto_tsquery($1)
            AND ($2::text IS NULL OR repo IS NULL OR repo = $2)
            AND ($3::text[] IS NULL OR lower(repo) = ANY($3::text[]))
          ORDER BY score DESC
          LIMIT 20`;

const FACT_REPO = `COALESCE(m.repo, substring(e.ref from '${REF_REPO_PATTERN}'))`;

// Excludes invalidated facts — a superseded belief must not surface as current.
const FACT_MATCH_SQL = `SELECT COALESCE(m.key, e.source || ':' || COALESCE(e.ref, e.id::text)) as key,
                substring(f.fact_text, 1, 300) as value,
                COALESCE(m.agent_id, e.agent_id) as agent_id,
                ts_rank(to_tsvector('english', f.fact_text), plainto_tsquery($1)) as score,
                CASE WHEN f.episode_id IS NOT NULL THEN 'episode' ELSE 'fact' END as source,
                ${FACT_REPO} as repo
           FROM memory.facts f
           LEFT JOIN memory.memories m ON m.id = f.memory_id
           LEFT JOIN memory.episodes e ON e.id = f.episode_id
          WHERE (m.id IS NULL OR (m.is_deleted = FALSE AND (m.expires_at IS NULL OR m.expires_at > now())))
            AND f.valid_to IS NULL
            AND to_tsvector('english', f.fact_text) @@ plainto_tsquery($1)
            AND ($2::text IS NULL OR ${FACT_REPO} IS NULL OR ${FACT_REPO} = $2)
            AND ($3::text[] IS NULL OR lower(${FACT_REPO}) = ANY($3::text[]))
          ORDER BY score DESC
          LIMIT 20`;

export function memorySearchRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: "/api/memory-search",
    options: zodResponse(
      {
        ...bearerScope("read"),
        ...repoLevel("read", { from: "query", name: "repo" }),
        validate: { query: zodValidate(MemorySearchQuery) },
      },
      MemorySearchSchema,
      {
        name: "MemorySearchResults",
        description: "Ranked memories and facts",
      },
    ),
    handler: withPool(getPool, serveMemorySearch),
  };
}

/** Memories and facts ranked lexically against one query, in that order. */
async function serveMemorySearch(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const { q, repo } = request.query as unknown as MemorySearchQuery;
  const params = [
    q,
    repo ?? null,
    readableReposOf(request)?.map((name) => name.toLowerCase()) ?? null,
  ];

  const [{ rows: memories }, { rows: facts }] = await Promise.all([
    pool.query(MEMORY_MATCH_SQL, params),
    pool.query(FACT_MATCH_SQL, params),
  ]);

  return h.response({ results: [...memories, ...facts] });
}

const MEMORY_LIST_SQL = `SELECT m.id, m.key, m.value, m.version, m.created_at, m.ttl_seconds,
            EXISTS(SELECT 1 FROM memory.facts f WHERE f.memory_id = m.id) as has_facts
       FROM memory.memories m
      WHERE m.agent_id = $1 AND m.is_deleted = FALSE
        AND (m.expires_at IS NULL OR m.expires_at > now())
        AND ($3::text[] IS NULL OR lower(m.repo) = ANY($3::text[]))
      ORDER BY m.created_at DESC
      LIMIT $2`;

export function listMemoriesRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: "/api/memories",
    options: zodResponse(
      {
        ...bearerScope("read"),
        ...repoLevel("read", SPANS_REPOS),
        validate: { query: zodValidate(MemoriesQuery) },
      },
      MemoryListSchema,
      {
        name: "MemoryList",
        description: "An agent's memories with versions and facts",
      },
    ),
    handler: withPool(getPool, serveMemoryList),
  };
}

/** An agent's memories with their versions and extracted facts — the browse view behind the memory page. */
async function serveMemoryList(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const { agent, limit } = request.query as unknown as MemoriesQuery;

  const { rows: memories } = await pool.query<{
    id: string;
    has_facts: boolean;
  }>(MEMORY_LIST_SQL, [
    agent,
    limit,
    readableReposOf(request)?.map((name) => name.toLowerCase()) ?? null,
  ]);

  return h.response({ memories: await withHistory(pool, memories) });
}

/** Attaches each memory's version history and extracted facts. */
async function withHistory(
  pool: Pool,
  memories: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  const detailed = [];

  for (const memory of memories) {
    detailed.push({
      ...memory,
      versions: await readMemoryVersions(pool, memory.id),
      facts: await readMemoryFacts(pool, memory),
    });
  }

  return detailed;
}

async function readMemoryVersions(pool: Pool, memoryId: unknown) {
  const { rows } = await pool.query(
    `SELECT version, value, created_at FROM memory.memory_versions
            WHERE memory_id = $1 ORDER BY version DESC`,
    [memoryId],
  );

  return rows;
}

/** The `has_facts` EXISTS flag on the row skips this query when there are none — 100 rows would otherwise be 100 extra round trips. */
async function readMemoryFacts(pool: Pool, memory: Record<string, unknown>) {
  if (!memory.has_facts) {
    return [];
  }
  const { rows } = await pool.query(
    `SELECT fact_text, created_at FROM memory.facts WHERE memory_id = $1`,
    [memory.id],
  );

  return rows;
}
