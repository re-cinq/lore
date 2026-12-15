// The knowledge-layer arm of context assembly (specs/utopia-graph-mirror FR13), read through the knowledge port: the `repo` and `adrs` sections read from a search over the whole documents of the repo's `docs` kind (specs, ADRs and every other markdown document), one item per document widened to the statements its hits were cut from, the `code` section from the `coverage` kind, the `history` section from the `history` kind, the `memories` and `episodes` sections from the memory search, the `cross_repo` section from the `docs` kind of each repository and the whole of each knowledge base linked in settings, every other section left out of the block.

import type { SourceItem } from "./context-assembly-format.js";
import {
  areaCount,
  codeQueryOf,
  fileNamesOf,
  queryTerms,
} from "./context-assembly-query-terms.js";
import {
  bothPages,
  historySection,
} from "./context-assembly-utopia-history.js";
import {
  contentOf,
  storedDocuments,
} from "./context-assembly-utopia-sections.js";
import { widenedDocuments } from "./context-assembly-utopia-documents.js";
import {
  memorySectionReader,
  type UtopiaMemoryRead,
} from "./context-assembly-utopia-memory.js";
import {
  COVERAGE_SECTIONS,
  coverageItems,
} from "./context-assembly-utopia-coverage.js";
import {
  LINKED_REPO_LIMIT,
  baseDocuments,
  linkedRepoItems,
} from "./context-assembly-linked.js";
import type { SectionReader } from "./context-assembly-types.js";
import type {
  KnowledgeHit,
  KnowledgeKind,
  KnowledgeLayer,
  KnowledgePage,
  KnowledgeSearch,
  KnowledgeScope,
} from "./knowledge-port.js";

/** What the arm reads with: the knowledge layer, the repository's store in it and the kinds that store holds. */
export interface UtopiaArm {
  layer: KnowledgeLayer;
  scope: KnowledgeScope;
  held: ReadonlySet<KnowledgeKind>;
  /** The linked repositories whose store holds `docs`: what the `cross_repo` section reads. */
  linked: { repo: string }[];
  /** The knowledge bases linked in settings: what the `cross_repo` section reads beside the linked repositories. */
  linkedBases: { kbId: string; name: string }[];
  /** The memory search behind the `memories` and `episodes` sections; without it they say there is no reader. */
  memories?: UtopiaMemoryRead;
}

const PAGE_SIZE = 50;

/** One search answers every section but the memory ones, so it asks for every kind they read; the `docs` kind names the store. */
const SEARCHED_KINDS: readonly KnowledgeKind[] = [
  "docs",
  "coverage",
  "history",
];

/** What each section the docs answer keeps: Lore's content types (`classifyFile`), and fewer documents than Lore's limits, since an eval answer used Utopia's 4th and 5th spec 3 times in 65 and its 3rd ADR or later never (2026-11-01, 40 questions). */
const SECTIONS: Partial<
  Record<string, { types: ReadonlySet<string>; limit: number }>
> = {
  repo: { types: new Set(["spec", "doc"]), limit: 3 },
  adrs: { types: new Set(["adr"]), limit: 2 },
};

interface UtopiaArmOptions {
  memories?: UtopiaMemoryRead;
  /** The repositories linked in settings; those whose store holds no `docs` are left out of the arm. */
  linkedRepos?: string[];
  linkedBases?: { kbId: string; name: string }[];
}

/** The arm when the layer holds the repository's documents, else null: the caller then answers with no sections. */
export async function utopiaArmOf(
  layer: KnowledgeLayer | null | undefined,
  repo: string | undefined,
  options: UtopiaArmOptions = {},
): Promise<UtopiaArm | null> {
  if (!layer || !repo || !(await holdsDocs(layer, { repo }))) {
    return null;
  }

  return armOver(layer, { repo }, options);
}

async function armOver(
  layer: KnowledgeLayer,
  scope: { repo: string },
  { memories, linkedRepos, linkedBases }: UtopiaArmOptions,
): Promise<UtopiaArm> {
  const [heldKinds, linked] = await Promise.all([
    layer.holds(scope, SEARCHED_KINDS),
    linkedWithDocs(layer, linkedRepos),
  ]);

  return {
    layer,
    scope,
    held: new Set(heldKinds),
    linked,
    linkedBases: linkedBases ?? [],
    memories,
  };
}

/** The linked repositories whose store holds documents, in the order settings list them. */
async function linkedWithDocs(
  layer: KnowledgeLayer,
  linkedRepos: string[] = [],
): Promise<{ repo: string }[]> {
  const scopes = linkedRepos.map((repo) => ({ repo }));
  const holding = await Promise.all(
    scopes.map((scope) => holdsDocs(layer, scope)),
  );

  return scopes.filter((_, index) => holding[index]);
}

/** Whether the repository's documents are there; a repository whose settings cannot be read is one without, as before the knowledge port, while a failed lookup of its other kinds still fails the assembly. */
async function holdsDocs(
  layer: KnowledgeLayer,
  scope: KnowledgeScope,
): Promise<boolean> {
  const held = await layer
    .holds(scope, ["docs"])
    .catch((): KnowledgeKind[] => []);

  return held.includes("docs");
}

/** One assembly's reader: every section shares one search, and a second page is asked for only by a section the first left short. */
export function utopiaSectionReader(
  arm: UtopiaArm,
  query: string,
): SectionReader {
  const terms = queryTerms(query);
  const docs = docsSectionReader(arm, query, {
    codeQuery: codeQueryOf(terms),
    areas: areaCount(terms),
  });
  const memorySection = memorySectionReader(arm.memories, query, terms);

  return (section) => {
    if (section.source === "cross_repo") {
      return crossRepoSection(arm, query);
    }

    return section.source === "history"
      ? historySection(historySearch(arm), fileNamesOf(terms))
      : (memorySection(section.source) ?? docs(section));
  };
}

function historySearch(arm: UtopiaArm) {
  return arm.held.has("history")
    ? {
        pages: (query: string) => bothPages(searchPages(arm, query)),
        whole: (key: string) => fetchedText(arm, "history", key),
      }
    : null;
}

/** The `code` section searches by the files and symbols the ticket names when it names any (FR13.9): a ticket's prose ranks spec statements, and the `code:` items it needs stand nowhere near its top 100; every other section reads the ticket's own search. */
function docsSectionReader(
  arm: UtopiaArm,
  query: string,
  { codeQuery, areas }: { codeQuery: string | null; areas: number },
): SectionReader {
  const page = searchPages(arm, query);
  const codePage = codeQuery ? searchPages(arm, codeQuery) : page;
  const stores = storesOf(arm);

  return async ({ source }) => {
    const read = hitsReader(arm, { source, areas }, stores);

    if (!read) {
      return { sources: [], status: "disabled" };
    }
    const sources = await sectionDocuments(
      source === "code" ? codePage : page,
      read,
    );

    return { sources, status: sources.length > 0 ? "ok" : "empty" };
  };
}

/** What a section's items are finished from, each read once per assembly: the stored `docs` documents. */
interface Stores {
  stored: (path: string) => Promise<string | null>;
}

function storesOf({
  layer,
  scope,
}: {
  layer: KnowledgeLayer;
  scope: KnowledgeScope;
}): Stores {
  return { stored: storedDocuments((key) => layer.fetch(scope, "docs", key)) };
}

/** An item's text, or null when the layer holds none or could not hand it back. */
async function fetchedText(
  { layer, scope }: UtopiaArm,
  kind: KnowledgeKind,
  key: string,
): Promise<string | null> {
  return contentOf(await layer.fetch(scope, kind, key));
}

/** The `cross_repo` section: the best documents of each linked repository's `docs`, interleaved by rank. */
async function crossRepoSection(
  { layer, linked, linkedBases }: UtopiaArm,
  query: string,
): ReturnType<SectionReader> {
  if (linked.length === 0 && linkedBases.length === 0) {
    return { sources: [], status: "disabled" };
  }
  const [repos, bases] = await Promise.all([
    Promise.all(linked.map((scope) => linkedItems(layer, scope, query))),
    Promise.all(linkedBases.map((base) => baseItems(layer, base, query))),
  ]);
  const sources = linkedRepoItems([...repos, ...bases]);

  return { sources, status: sources.length > 0 ? "ok" : "empty" };
}

async function linkedItems(
  layer: KnowledgeLayer,
  scope: { repo: string },
  query: string,
): Promise<{ repo: string; documents: SourceItem[] }> {
  const answer = await layer.search(scope, query, {
    kinds: ["docs"],
    window: { topK: PAGE_SIZE, offset: 0 },
  });
  const filter = {
    types: new Set(["spec", "doc", "adr"]),
    limit: LINKED_REPO_LIMIT,
  };
  const { stored } = storesOf({ layer, scope });

  return {
    repo: scope.repo,
    documents: await widenedDocuments(pageOf(answer).hits, filter, stored),
  };
}

/** A linked base's best passage per document, in score order; a base that cannot be searched contributes nothing. */
async function baseItems(
  layer: KnowledgeLayer,
  { kbId, name }: { kbId: string; name: string },
  query: string,
): Promise<{ repo: string; documents: SourceItem[] }> {
  const answer = await layer
    .searchBase(kbId, query, { topK: PAGE_SIZE, offset: 0 })
    .catch((): KnowledgeSearch => ({ status: "not_set_up" }));

  return { repo: name, documents: baseDocuments(pageOf(answer).hits) };
}

function hitsReader(
  arm: UtopiaArm,
  { source, areas }: { source: string; areas: number },
  { stored }: Stores,
): HitsReader | null {
  const docs = SECTIONS[source];

  if (!docs) {
    return coverageReader(arm, source);
  }
  const limit = scopedLimit(docs.limit, areas);
  const filter = { types: docs.types, limit };

  return {
    itemsOf: (hits) => widenedDocuments(hits, filter, stored),
    limit,
    eager: false,
  };
}

/** A ticket naming several places gets room for each: one more document per place past the first, up to twice the section's limit. */
function scopedLimit(limit: number, areas: number): number {
  return limit + Math.min(limit, Math.max(0, areas - 1));
}

function coverageReader(arm: UtopiaArm, source: string): HitsReader | null {
  const coverage = COVERAGE_SECTIONS[source];

  return coverage && arm.held.has("coverage")
    ? {
        itemsOf: (hits) => coverageItems(hits, coverage),
        limit: coverage.limit,
        eager: true,
      }
    : null;
}

interface HitsReader {
  itemsOf: (hits: KnowledgeHit[]) => Promise<SourceItem[]>;
  limit: number;
  /** Whether the second page is asked for together with the first: a coverage section's hits are rare among a search's documents, so it needs both nearly every time, and waiting for the first before asking is a second search's latency for nothing. */
  eager: boolean;
}

/** The search's pages, each asked for once however many sections read it; no window reaches past 100, so there are two. */
function searchPages(
  arm: UtopiaArm,
  query: string,
): (index: number) => Promise<KnowledgePage> {
  const pages: Promise<KnowledgePage>[] = [];

  return (index) => (pages[index] ??= searchPage(arm, query, index));
}

async function searchPage(
  { layer, scope }: UtopiaArm,
  query: string,
  index: number,
): Promise<KnowledgePage> {
  const answer = await layer.search(scope, query, {
    kinds: SEARCHED_KINDS,
    window: { topK: PAGE_SIZE, offset: index * PAGE_SIZE },
  });

  return pageOf(answer);
}

/** A store that holds none of the kinds answers no hits. */
function pageOf(
  answer: Awaited<ReturnType<KnowledgeLayer["search"]>>,
): KnowledgePage {
  return answer.status === "ok"
    ? { hits: answer.hits, hasMore: answer.hasMore }
    : { hits: [], hasMore: false };
}

/** The first page's documents, or both pages' when the first left the section short and Utopia has more; an eager reader has the second page on its way before the first answers. */
async function sectionDocuments(
  page: (index: number) => Promise<KnowledgePage>,
  { itemsOf, limit, eager }: HitsReader,
): Promise<SourceItem[]> {
  const firstPage = page(0);
  const secondPage = eager ? page(1).catch(() => null) : null;
  const first = await firstPage;
  const documents = await itemsOf(first.hits);

  if (!first.hasMore || documents.length >= limit) {
    return documents;
  }
  const second = (await secondPage) ?? (await page(1));

  return itemsOf([...first.hits, ...second.hits]);
}
