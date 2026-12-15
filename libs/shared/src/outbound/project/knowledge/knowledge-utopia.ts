// The Utopia adapter of the knowledge layer's read side (specs/utopia-graph-mirror FR21): a scope's kinds are the Utopia sources Lore pushed them to, a search is one search of the knowledge base the first held kind lives in, and a fetch reads the item Lore pushed under its key. Utopia's ids, sources and shapes stay in here.

import type { SearchHit } from "../../../domain/utopia/read-shapes.js";
import { errorMessage } from "../../../lib/error-classify.js";
import type { UtopiaReads } from "../../utopia/utopia-reads.js";
import type {
  KnowledgeFetch,
  KnowledgeHit,
  KnowledgeKind,
  KnowledgeLayer,
  KnowledgeScope,
  KnowledgeSearch,
  KnowledgeSearchOptions,
  KnowledgeWindow,
} from "./knowledge-port.js";

/** Where a scope keeps a kind: the knowledge base and the source Lore pushed it to. */
export interface UtopiaSourceRef {
  kbId: string;
  sourceId: string;
}

/** The source a scope keeps a kind in; null when nothing of that kind was pushed there yet. */
export type UtopiaSourceLocator = (
  scope: KnowledgeScope,
  kind: KnowledgeKind,
) => Promise<UtopiaSourceRef | null>;

const ALL_KINDS: readonly KnowledgeKind[] = [
  "docs",
  "coverage",
  "history",
  "issues",
  "memories",
  "episodes",
];

/** The knowledge layer over Utopia's reads, its sources found by the locator. */
export function utopiaKnowledge(
  reads: UtopiaReads,
  locate: UtopiaSourceLocator,
): KnowledgeLayer {
  return {
    holds: async (scope, kinds = ALL_KINDS) => {
      const located = await locateAll(locate, scope, kinds);

      return located.filter(({ source }) => source).map(({ kind }) => kind);
    },
    search: (scope, query, options) =>
      searchScope(reads, locate, { scope, query, options }),
    fetch: (scope, kind, key) => fetchItem(reads, locate, { scope, kind, key }),
    searchBase: (kbId, query, window) =>
      searchWholeBase(reads, { kbId, query, window }),
  };
}

async function searchWholeBase(
  reads: UtopiaReads,
  {
    kbId,
    query,
    window,
  }: { kbId: string; query: string; window: KnowledgeWindow },
): Promise<KnowledgeSearch> {
  const page = await reads.search(kbId, query, window);

  return {
    status: "ok",
    store: kbId,
    hits: page.hits.map((hit) => knowledgeHit(hit, new Map())),
    hasMore: page.hasMore,
  };
}

interface LocatedKind {
  kind: KnowledgeKind;
  source: UtopiaSourceRef | null;
}

function locateAll(
  locate: UtopiaSourceLocator,
  scope: KnowledgeScope,
  kinds: readonly KnowledgeKind[],
): Promise<LocatedKind[]> {
  return Promise.all(
    kinds.map(async (kind) => ({ kind, source: await locate(scope, kind) })),
  );
}

interface SearchAsked {
  scope: KnowledgeScope;
  query: string;
  options: KnowledgeSearchOptions;
}

async function searchScope(
  reads: UtopiaReads,
  locate: UtopiaSourceLocator,
  { scope, query, options }: SearchAsked,
): Promise<KnowledgeSearch> {
  const located = await locateAll(locate, scope, options.kinds);
  const store = located.find(({ source }) => source)?.source;

  if (!store) {
    return { status: "not_set_up" };
  }
  const page = await reads.search(store.kbId, query, options.window);
  const kindOf = kindsBySource(located);

  return {
    status: "ok",
    store: store.kbId,
    hits: page.hits.map((hit) => knowledgeHit(hit, kindOf)),
    hasMore: page.hasMore,
  };
}

function kindsBySource(located: LocatedKind[]): Map<string, KnowledgeKind> {
  return new Map(
    located.flatMap(({ kind, source }) =>
      source ? [[source.sourceId, kind] as const] : [],
    ),
  );
}

/** Utopia's chunk in Lore's shape: its source named by the kind Lore pushed there, its external id by the key Lore pushed it under. */
export function knowledgeHit(
  hit: SearchHit,
  kindOf: ReadonlyMap<string, KnowledgeKind>,
): KnowledgeHit {
  return {
    kind: (hit.sourceId && kindOf.get(hit.sourceId)) || null,
    key: hit.externalId,
    text: hit.text,
    score: hit.score,
    seq: hit.seq,
  };
}

/** A 404 is an item Utopia does not hold (never pushed, or tombstoned); any other failure, finding the source included, is said as one. */
async function fetchItem(
  reads: UtopiaReads,
  locate: UtopiaSourceLocator,
  asked: { scope: KnowledgeScope; kind: KnowledgeKind; key: string },
): Promise<KnowledgeFetch> {
  try {
    const source = await locate(asked.scope, asked.kind);

    return source
      ? await storedItem(reads, source, asked.key)
      : { status: "not_set_up" };
  } catch (err) {
    return { status: "failed", error: errorMessage(err) };
  }
}

async function storedItem(
  reads: UtopiaReads,
  { kbId, sourceId }: UtopiaSourceRef,
  key: string,
): Promise<KnowledgeFetch> {
  const stored = await reads.documentByExternalId(kbId, sourceId, key);

  return stored
    ? { status: "found", content: stored.content }
    : { status: "not_found" };
}
