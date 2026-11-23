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
import { repoLevel, SPANS_REPOS } from "../../http/repo-guard.js";
import { zodValidate } from "../../http/zod-validate.js";
import { EpisodesQuery, EpisodePageSchema } from "./memory-browse-schemas.js";
import { readableLower } from "./readable-lower.js";
import { withPool } from "../with-pool.js";

export function listEpisodesRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: "/api/episodes",
    options: zodResponse(
      {
        ...bearerScope("read"),
        ...repoLevel("read", SPANS_REPOS),
        validate: { query: zodValidate(EpisodesQuery) },
      },
      EpisodePageSchema,
      { name: "EpisodePage", description: "A page of ingested episodes" },
    ),
    handler: withPool(getPool, serveEpisodeList),
  };
}

/** Recent episodes — the raw text facts were extracted FROM, which is what makes an extracted fact auditable. */
async function serveEpisodeList(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const { source, agent, limit, offset } =
    request.query as unknown as EpisodesQuery;
  const { where, params } = episodeFilter(
    source,
    agent,
    readableLower(request),
  );
  const total = await readEpisodeCount(pool, where, params);
  const { rows: episodes } = await pool.query(
    episodePageSql(where, params.length),
    [...params, limit, offset],
  );

  return h.response({ episodes, total });
}

function episodeFilter(
  source: string | undefined,
  agent: string | undefined,
  readable: string[] | null,
) {
  const refRepo = `lower(substring(e.ref from '${REF_REPO_PATTERN}'))`;
  const active = [
    [source?.trim(), "e.source = $N"],
    [agent?.trim(), "e.agent_id = $N"],
    [readable, `${refRepo} = ANY($N::text[])`],
  ].filter(([value]) => value);
  const conditions = active.map(([, sql], index) =>
    String(sql).replace("$N", `$${index + 1}`),
  );

  return {
    where: conditions.length ? `WHERE ${conditions.join(" AND ")}` : "",
    params: active.map(([value]) => value),
  };
}

async function readEpisodeCount(
  pool: Pool,
  where: string,
  params: unknown[],
): Promise<number> {
  const { rows } = await pool.query<{ count: number }>(
    `SELECT count(*)::int as count FROM memory.episodes e ${where}`,
    params,
  );

  return rows[0]?.count ?? 0;
}

function episodePageSql(where: string, paramCount: number): string {
  return `SELECT e.id, e.agent_id, e.source, e.ref,
            LEFT(e.content, 300) as content_preview,
            (SELECT count(*)::int FROM memory.facts f WHERE f.episode_id = e.id) as fact_count,
            e.created_at
       FROM memory.episodes e
       ${where}
      ORDER BY e.created_at DESC
      LIMIT $${paramCount + 1} OFFSET $${paramCount + 2}`;
}
