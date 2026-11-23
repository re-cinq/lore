import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { zodResponse } from "../../http/zod-response.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel, SPANS_REPOS } from "../../http/repo-guard.js";
import { readableLower } from "./readable-lower.js";
import { listEpisodesRoute } from "./memory-episodes.js";
import { zodValidate } from "../../http/zod-validate.js";
import { DB_UNAVAILABLE } from "../common-schemas.js";
import {
  GraphBrowseQuery,
  PoolListSchema,
  PoolDetailSchema,
  GraphBrowseSchema,
} from "./memory-browse-schemas.js";
import {
  memorySearchRoute,
  listMemoriesRoute,
} from "./memory-search-routes.js";

export {
  memorySearchRoute,
  listMemoriesRoute,
} from "./memory-search-routes.js";
import { withPool } from "../with-pool.js";

// Memory browse reads (ADR-032), shaped per SCREEN not per table — one round trip per page.

export function memoryBrowseRoutes(getPool: () => Pool | null): ServerRoute[] {
  return [
    graphBrowseRoute(getPool),
    listPoolsRoute(getPool),
    poolDetailRoute(getPool),
    listEpisodesRoute(getPool),
    memorySearchRoute(getPool),
    listMemoriesRoute(getPool),
  ];
}

function graphBrowseRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: "/api/graph-browse",
    options: zodResponse(
      {
        ...bearerScope("read"),
        ...repoLevel("read", SPANS_REPOS),
        validate: { query: zodValidate(GraphBrowseQuery) },
      },
      GraphBrowseSchema,
      {
        name: "GraphBrowse",
        description: "Entities and edges of the knowledge graph",
      },
    ),
    handler: withPool(getPool, serveGraphBrowse),
  };
}

/** Entities and edges of the knowledge graph, for browsing rather than querying — the whole neighbourhood, not the answer to a question. */
async function serveGraphBrowse(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const { entity, type, show_invalid } =
    request.query as unknown as GraphBrowseQuery;
  const readable = readableLower(request);
  const { rows: statRows } = await readGraphStats(pool, readable);
  const { rows: entityTypes } = await readEntityTypes(pool, readable);
  const { rows: entities } = await readEntities(pool, type, readable);

  return h.response({
    stats: statRows[0] ?? {},
    entity_types: entityTypes,
    entities,
    edges: await readEdgesFor(pool, { entity, show_invalid, readable }),
  });
}

const GRAPH_STATS_SQL = `
        SELECT
          (SELECT count(*)::int FROM memory.entities) as entity_count,
          (SELECT count(*)::int FROM memory.edges WHERE valid_to IS NULL) as active_edge_count,
          (SELECT count(*)::int FROM memory.edges WHERE valid_to IS NOT NULL) as invalidated_edge_count
      `;

// $1 is the signed-in person's lower-cased readable repository list.
const SCOPED_GRAPH_STATS_SQL = `
        SELECT
          (SELECT count(*)::int FROM memory.entities
            WHERE lower(repo) = ANY($1::text[])) as entity_count,
          (SELECT count(*)::int FROM memory.edges e
            JOIN memory.entities src ON src.id = e.source_id
            JOIN memory.entities tgt ON tgt.id = e.target_id
            WHERE e.valid_to IS NULL
              AND lower(src.repo) = ANY($1::text[]) AND lower(tgt.repo) = ANY($1::text[])) as active_edge_count,
          (SELECT count(*)::int FROM memory.edges e
            JOIN memory.entities src ON src.id = e.source_id
            JOIN memory.entities tgt ON tgt.id = e.target_id
            WHERE e.valid_to IS NOT NULL
              AND lower(src.repo) = ANY($1::text[]) AND lower(tgt.repo) = ANY($1::text[])) as invalidated_edge_count
      `;

function readGraphStats(pool: Pool, readable: string[] | null) {
  if (!readable) {
    return pool.query(GRAPH_STATS_SQL);
  }

  return pool.query(SCOPED_GRAPH_STATS_SQL, [readable]);
}

function readEntityTypes(pool: Pool, readable: string[] | null) {
  const where = readable ? "WHERE lower(repo) = ANY($1::text[])" : "";

  return pool.query(
    `SELECT entity_type, count(*)::int as cnt
       FROM memory.entities
       ${where}
      GROUP BY entity_type
      ORDER BY cnt DESC`,
    readable ? [readable] : [],
  );
}

function readEntities(
  pool: Pool,
  type: string | undefined,
  readable: string[] | null,
): Promise<{ rows: Record<string, unknown>[] }> {
  const { where, params } = entityWhere(type, readable);

  return pool.query(
    `SELECT en.id, en.name, en.entity_type, en.repo, en.updated_at,
                (SELECT count(*)::int FROM memory.edges e
                  WHERE (e.source_id = en.id OR e.target_id = en.id)
                    AND e.valid_to IS NULL) as edge_count
           FROM memory.entities en
           ${where}
          ORDER BY en.updated_at DESC
          LIMIT 50`,
    params,
  );
}

function entityWhere(type: string | undefined, readable: string[] | null) {
  const active = [
    [type, "en.entity_type = $N"],
    [readable, "lower(en.repo) = ANY($N::text[])"],
  ].filter(([value]) => value);
  const clauses = active.map(([, sql], index) =>
    String(sql).replace("$N", `$${index + 1}`),
  );

  return {
    where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "",
    params: active.map(([value]) => value),
  };
}

/** Which entity's edges to read, and whether invalidated ones count. */
interface EdgeScope {
  entity?: string | undefined;
  show_invalid?: boolean | undefined;
  readable: string[] | null;
}

/** Only a SELECTED entity has edges to show — unselected, this is the explorer's costliest query, so it is not run at all. */
async function readEdgesFor(
  pool: Pool,
  scope: EdgeScope,
): Promise<Record<string, unknown>[]> {
  const { entity, readable } = scope;

  if (!entity) {
    return [];
  }
  const params = readable ? [entity, readable] : [entity];
  const { rows } = await pool.query(edgesSql(scope), params);

  return rows;
}

function edgesSql({ show_invalid, readable }: EdgeScope): string {
  const repoClause = readable
    ? "AND (lower(s.repo) = ANY($2::text[]) AND lower(t.repo) = ANY($2::text[]))"
    : "";

  return `SELECT s.name as source_name, s.entity_type as source_type,
                      e.relation_type, t.name as target_name, t.entity_type as target_type,
                      e.valid_from, e.valid_to,
                      CASE WHEN ep.id IS NOT NULL THEN 'episode' ELSE 'memory' END as source_label
                 FROM memory.edges e
                 JOIN memory.entities s ON s.id = e.source_id
                 JOIN memory.entities t ON t.id = e.target_id
                 LEFT JOIN memory.episodes ep ON ep.id = e.source_episode_id
                WHERE (LOWER(s.name) = LOWER($1) OR LOWER(t.name) = LOWER($1))
                  ${repoClause}
                  ${show_invalid ? "" : "AND e.valid_to IS NULL"}
                ORDER BY e.valid_from DESC
                LIMIT 50`;
}

const POOL_LIST_SQL = `
        SELECT sp.id, sp.name, sp.created_by, sp.created_at,
               count(m.id)::int as entry_count,
               count(DISTINCT m.agent_id)::int as agent_count
          FROM memory.shared_pools sp
          LEFT JOIN memory.memories m ON m.pool_id = sp.id AND m.is_deleted = FALSE
         GROUP BY sp.id
         ORDER BY sp.created_at DESC
      `;

function listPoolsRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: "/api/pools",
    options: zodResponse(bearerScope("read"), PoolListSchema, {
      name: "SharedPoolList",
      description: "Every shared pool, with how much it holds",
    }),
    handler: (_request, h) => servePoolList(getPool, h),
  };
}

async function servePoolList(
  getPool: () => Pool | null,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const pool = getPool();

  enforceTrue(pool, apiError(503), DB_UNAVAILABLE);
  const { rows } = await pool.query(POOL_LIST_SQL);

  return h.response({ pools: rows });
}

function poolDetailRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: "/api/pools/{name}",
    options: zodResponse(bearerScope("read"), PoolDetailSchema, {
      name: "SharedPoolDetail",
      description: "One pool and the live entries in it",
      errors: [404],
    }),
    handler: withPool(getPool, servePoolDetail),
  };
}

/** One shared pool and what it holds. Pools are how memory crosses agent boundaries, so the count is what tells a reader whether anyone is actually using it. */
async function servePoolDetail(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const { rows } = await pool.query(
    `SELECT id, name, created_by, created_at
       FROM memory.shared_pools WHERE name = $1`,
    [request.params.name],
  );

  enforceTrue(rows.length !== 0, apiError(404), "Pool not found");

  return h.response({
    pool: rows[0],
    entries: await readPoolEntries(pool, rows[0].id),
  });
}

/** The live entries of one pool — expired and soft-deleted memories are not what it holds. */
async function readPoolEntries(pool: Pool, poolId: unknown) {
  const { rows } = await pool.query(
    `SELECT m.id, m.key, m.value, m.agent_id, m.version, m.created_at
       FROM memory.memories m
      WHERE m.pool_id = $1
        AND m.is_deleted = FALSE
        AND (m.expires_at IS NULL OR m.expires_at > now())
      ORDER BY m.created_at DESC`,
    [poolId],
  );

  return rows;
}
