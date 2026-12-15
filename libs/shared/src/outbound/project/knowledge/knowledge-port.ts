/** Knowledge port for specs/ADRs/graph reads, and the searches and fetches a knowledge layer (today Utopia) answers in Lore's own shapes. */

import type { LiveGraphResult } from "./live-graph.js";

export interface AssembledContext {
  text: string;
}

export interface DocRef {
  path: string;
  title: string;
}

/** Single-sourced queryTrace stub response. */
export const TRACE_NOT_DEPLOYED_MESSAGE =
  "Trace queries are not yet available: the spec-traceability graph projection is not deployed in this build.";

/** How many developers ran a local session against a repository, and when the last one was. */
export interface SessionActivity {
  developers: number;
  lastAt: string | null;
}

/** What Lore keeps in a knowledge layer: a repository's documents (`docs`), its test coverage (`coverage`), its commits (`history`) and its issues (`issues`), and the memories and episodes of a repository or the org. */
export type KnowledgeKind =
  "docs" | "coverage" | "history" | "issues" | "memories" | "episodes";

/** Whose store is read: one repository's, or the org's own (the memories no onboarded repository owns). A read that spans repositories names each one; nothing reads every store at once. */
export type KnowledgeScope = { repo: string } | { org: true };

/** One passage a search matched. */
export interface KnowledgeHit {
  /** What the passage belongs to; null for a passage of anything Lore did not put there under one of its kinds. */
  kind: KnowledgeKind | null;
  /** The key Lore stored the item under, such as `doc:specs/a/spec.md` or `issue:12`; null when Lore stored nothing under one. */
  key: string | null;
  text: string;
  /** The layer's own relevance score, higher is better. */
  score: number;
  /** Where the passage stands in its item, 0 first. */
  seq: number;
}

export interface KnowledgePage {
  hits: KnowledgeHit[];
  /** Whether the next window holds more hits. */
  hasMore: boolean;
}

export interface KnowledgeWindow {
  /** At most 50; no window reaches past the 100th hit. */
  topK: number;
  offset: number;
}

export interface KnowledgeSearchOptions {
  /** The kinds the search is for, the first held one naming the store read; a hit of the store's other contents still comes back, labelled with no kind. */
  kinds: readonly KnowledgeKind[];
  window: KnowledgeWindow;
}

/** A search that ran, or one the scope holds none of the asked kinds for. A search that failed rejects. */
export type KnowledgeSearch =
  | ({
      status: "ok";
      /** Which store answered: two scopes kept in one store answer the same id, so a reader of several scopes reads that store's hits once. */
      store: string;
    } & KnowledgePage)
  | { status: "not_set_up" };

/** A fetch tells an item that is not there from a layer that could not be read. */
export type KnowledgeFetch =
  | { status: "found"; content: string }
  | { status: "not_found" }
  | { status: "not_set_up" }
  | { status: "failed"; error: string };

/** The read side of a knowledge layer. Lore's permission checks stay at its entry points: the layer reads whatever scope it is given. */
export interface KnowledgeLayer {
  /** The kinds the layer holds for a scope, of those named when `kinds` is given; none when it holds nothing there yet. */
  holds(
    scope: KnowledgeScope,
    kinds?: readonly KnowledgeKind[],
  ): Promise<KnowledgeKind[]>;
  search(
    scope: KnowledgeScope,
    query: string,
    options: KnowledgeSearchOptions,
  ): Promise<KnowledgeSearch>;
  fetch(
    scope: KnowledgeScope,
    kind: KnowledgeKind,
    key: string,
  ): Promise<KnowledgeFetch>;
  /** A whole knowledge base no Lore scope names, searched as it stands: its hits carry no kind. */
  searchBase(
    kbId: string,
    query: string,
    window: KnowledgeWindow,
  ): Promise<KnowledgeSearch>;
}

/** The layer of a deployment that has none: it holds nothing anywhere. */
export const NO_KNOWLEDGE_LAYER: KnowledgeLayer = {
  holds: async () => [],
  search: async () => ({ status: "not_set_up" }),
  fetch: async () => ({ status: "not_set_up" }),
  searchBase: async () => ({ status: "not_set_up" }),
};

export interface KnowledgePort extends KnowledgeLayer {
  assembleContext(repo: string, query: string): Promise<AssembledContext>;
  queryLiveGraph(repo: string, term?: string): Promise<LiveGraphResult[]>;
  queryTrace(repo: string, query: string): Promise<string>;
  listSpecs(repo: string): Promise<DocRef[]>;
  listAdrs(repo: string): Promise<DocRef[]>;
  sessionActivity(repo: string): Promise<SessionActivity>;
}
