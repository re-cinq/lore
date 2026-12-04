import type {
  KnowledgePort,
  AssembledContext,
  DocRef,
  SessionActivity,
  KnowledgeFetch,
  KnowledgeKind,
  KnowledgeSearch,
  KnowledgeSearchOptions,
} from "./knowledge-port.js";
import type { LiveGraphResult } from "./live-graph.js";

/** Repo-bound reads over specs, ADRs, knowledge graph, and trace. */
export class KnowledgeView {
  constructor(
    private readonly repo: string,
    private readonly knowledge: KnowledgePort,
  ) {}

  assembleContext(query: string): Promise<AssembledContext> {
    return this.knowledge.assembleContext(this.repo, query);
  }

  queryLiveGraph(term?: string): Promise<LiveGraphResult[]> {
    return this.knowledge.queryLiveGraph(this.repo, term);
  }

  queryTrace(query: string): Promise<string> {
    return this.knowledge.queryTrace(this.repo, query);
  }

  listSpecs(): Promise<DocRef[]> {
    return this.knowledge.listSpecs(this.repo);
  }

  listAdrs(): Promise<DocRef[]> {
    return this.knowledge.listAdrs(this.repo);
  }

  sessionActivity(): Promise<SessionActivity> {
    return this.knowledge.sessionActivity(this.repo);
  }

  /** A search of the repo's own store; the org's memories are another scope, read through the port itself. */
  search(
    query: string,
    options: KnowledgeSearchOptions,
  ): Promise<KnowledgeSearch> {
    return this.knowledge.search({ repo: this.repo }, query, options);
  }

  fetch(kind: KnowledgeKind, key: string): Promise<KnowledgeFetch> {
    return this.knowledge.fetch({ repo: this.repo }, kind, key);
  }
}
