import type { PgPool } from "../../memory-store.js";
import { resolveChunkSchemaForRepo } from "../chunks/chunk-schema.js";
import { queryLiveGraph, type LiveGraphResult } from "./live-graph.js";
import { assembleContext as runAssembleContext } from "./context-assembly.js";
import {
  NO_KNOWLEDGE_LAYER,
  TRACE_NOT_DEPLOYED_MESSAGE,
  type KnowledgePort,
  type AssembledContext,
  type DocRef,
  type SessionActivity,
  type KnowledgeFetch,
  type KnowledgeKind,
  type KnowledgeLayer,
  type KnowledgeScope,
  type KnowledgeSearch,
  type KnowledgeWindow,
  type KnowledgeSearchOptions,
} from "./knowledge-port.js";

const SESSION_ACTIVITY_SQL = `SELECT count(DISTINCT agent_id)::int AS developers, max(created_at) AS last_at
  FROM memory.episodes WHERE source = 'session' AND ref = $1`;

/** KnowledgePort over Postgres with team-schema chunk resolution; its searches and fetches are the knowledge layer's it is given, none by default. */
export class PgKnowledge implements KnowledgePort {
  /* eslint-disable re-lint/no-duplicate-code -- the SQL knowledge adapter hands searches and fetches to the layer it is given, as the in-memory double does; no-forwarding-class rules out the base class that would hold them once */
  constructor(
    private readonly pool: PgPool,
    private readonly layer: KnowledgeLayer = NO_KNOWLEDGE_LAYER,
  ) {}

  holds(
    scope: KnowledgeScope,
    kinds?: readonly KnowledgeKind[],
  ): Promise<KnowledgeKind[]> {
    return this.layer.holds(scope, kinds);
  }

  search(
    scope: KnowledgeScope,
    query: string,
    options: KnowledgeSearchOptions,
  ): Promise<KnowledgeSearch> {
    return this.layer.search(scope, query, options);
  }

  fetch(
    scope: KnowledgeScope,
    kind: KnowledgeKind,
    key: string,
  ): Promise<KnowledgeFetch> {
    return this.layer.fetch(scope, kind, key);
  }

  searchBase(
    kbId: string,
    query: string,
    window: KnowledgeWindow,
  ): Promise<KnowledgeSearch> {
    return this.layer.searchBase(kbId, query, window);
  }
  /* eslint-enable re-lint/no-duplicate-code */

  async assembleContext(
    repo: string,
    query: string,
  ): Promise<AssembledContext> {
    const result = await runAssembleContext(this.pool, query, { repo });

    return { text: result.text };
  }

  queryLiveGraph(repo: string, term?: string): Promise<LiveGraphResult[]> {
    return queryLiveGraph(this.pool, { entity: term, repo });
  }

  // eslint-disable-next-line re-lint/no-duplicate-code -- the SQL knowledge adapter; all it shares with the in-memory double is the port's method run, and no-forwarding-class rules out the base class that would declare it once
  queryTrace(): Promise<string> {
    return Promise.resolve(TRACE_NOT_DEPLOYED_MESSAGE);
  }

  listSpecs(repo: string): Promise<DocRef[]> {
    return this.listDocs(repo, "spec");
  }

  listAdrs(repo: string): Promise<DocRef[]> {
    return this.listDocs(repo, "adr");
  }

  async sessionActivity(repo: string): Promise<SessionActivity> {
    const { rows } = await this.pool.query<{
      developers: number;
      last_at: Date | string | null;
    }>(SESSION_ACTIVITY_SQL, [repo]);
    const lastAt = rows[0]?.last_at ?? null;

    return {
      developers: rows[0]?.developers ?? 0,
      lastAt: lastAt === null ? null : new Date(lastAt).toISOString(),
    };
  }

  private async listDocs(
    repo: string,
    contentType: "spec" | "adr",
  ): Promise<DocRef[]> {
    const schema = await resolveChunkSchemaForRepo(this.pool, repo);
    const { rows } = await this.pool.query<{ file_path: string }>(
      `SELECT DISTINCT file_path FROM ${schema}.chunks
        WHERE content_type = $1 AND repo = $2 AND file_path LIKE '%.md'
        ORDER BY file_path`,
      [contentType, repo],
    );

    return rows.map((r) => ({ path: r.file_path, title: r.file_path }));
  }
}
