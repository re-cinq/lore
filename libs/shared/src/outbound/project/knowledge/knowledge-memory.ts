import type { LiveGraphResult } from "./live-graph.js";
import {
  TRACE_NOT_DEPLOYED_MESSAGE,
  type KnowledgePort,
  type AssembledContext,
  type DocRef,
  type SessionActivity,
} from "./knowledge-port.js";

/** A seeded local-session episode (`memory.episodes` with `source = 'session'` in Pg). */
export interface SeedSession {
  repo: string;
  agentId: string;
  createdAt: string;
}

/** A seeded chunk row the doc listings read (`{schema}.chunks` in Pg). */
export interface SeedDoc {
  repo: string;
  path: string;
  contentType: "spec" | "adr" | string;
}

/** In-memory {@link KnowledgePort}: behavioral spec double for the Pg adapter. */
export class InMemoryKnowledge implements KnowledgePort {
  private readonly docs: SeedDoc[];
  private readonly graph: LiveGraphResult[];
  private readonly contextText: string;
  private readonly sessions: SeedSession[];

  constructor(
    opts: {
      docs?: SeedDoc[];
      graph?: LiveGraphResult[];
      contextText?: string;
      sessions?: SeedSession[];
    } = {},
  ) {
    this.docs = opts.docs ?? [];
    this.graph = opts.graph ?? [];
    this.contextText = opts.contextText ?? "";
    this.sessions = opts.sessions ?? [];
  }

  async assembleContext(
    _repo: string,
    _query: string,
  ): Promise<AssembledContext> {
    return { text: this.contextText };
  }

  async queryLiveGraph(
    _repo: string,
    term?: string,
  ): Promise<LiveGraphResult[]> {
    // An empty/absent term takes the all-edges branch, like Pg's `if (entity)`.
    if (!term) {
      return [...this.graph];
    }

    // Case-insensitive EXACT name match over seeded rows (Pg query also walks incoming leg, repo-scopes, orders by valid_from, limits).
    return this.graph.filter(
      (r) => r.entity.toLowerCase() === term.toLowerCase(),
    );
  }

  // eslint-disable-next-line re-lint/no-duplicate-code -- the in-memory knowledge adapter; it answers the port's method list so it stays interchangeable with the pg one, which is the whole reason a double exists
  queryTrace(_repo: string, _query: string): Promise<string> {
    return Promise.resolve(TRACE_NOT_DEPLOYED_MESSAGE);
  }

  listSpecs(repo: string): Promise<DocRef[]> {
    return this.listDocs(repo, "spec");
  }

  listAdrs(repo: string): Promise<DocRef[]> {
    return this.listDocs(repo, "adr");
  }

  async sessionActivity(repo: string): Promise<SessionActivity> {
    const sessions = this.sessions.filter((s) => s.repo === repo);
    const newestFirst = sessions
      .map((s) => s.createdAt)
      .sort()
      .reverse();

    return {
      developers: new Set(sessions.map((s) => s.agentId)).size,
      lastAt: newestFirst[0] ?? null,
    };
  }

  private async listDocs(
    repo: string,
    contentType: "spec" | "adr",
  ): Promise<DocRef[]> {
    // SELECT DISTINCT file_path … WHERE content_type/repo … LIKE '%.md' ORDER BY file_path
    const paths = this.docs
      .filter(
        (d) =>
          d.contentType === contentType &&
          d.repo === repo &&
          d.path.endsWith(".md"),
      )
      .map((d) => d.path);

    return [...new Set(paths)].sort().map((path) => ({ path, title: path }));
  }
}
