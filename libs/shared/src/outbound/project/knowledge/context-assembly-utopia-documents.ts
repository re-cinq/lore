// The docs documents of the knowledge-layer arm (specs/utopia-graph-mirror FR13.10): a search's hits grouped by the document they came from, scored, kept above the relevance floor, and widened from chunks to the statements they were cut from.

import { classifyFile } from "../../../domain/content-classify.js";
import { withoutLocation } from "../../../domain/utopia/docs/doc-text.js";
import { docPathOf } from "../../../domain/utopia/read-shapes.js";
import type { KnowledgeHit } from "./knowledge-port.js";
import type { SourceItem } from "./context-assembly-format.js";
import { mkItem, normalizeScores } from "./context-assembly-items.js";
import { widenedChunks } from "./context-assembly-utopia-sections.js";

/** A document is kept only while its best hit scores at least this share of the search's best document hit: of 36 eval questions, documents at or above it were used by the answer 74% of the time and those under it 15%, and every question's own document stood above it (2026-11-01). */
const RELEVANCE_FLOOR = 0.75;

export interface DocumentFilter {
  types: ReadonlySet<string>;
  limit: number;
}

interface DocumentHits {
  path: string;
  contentType: string;
  score: number;
  chunks: { seq: number; text: string }[];
}

/** The documents the hits name, one item each in the rank of its best hit, scored so the best is 1 as Lore's are: the `docs` passages only, every chunk of a document that matched, in the order they stand in it. */
export function utopiaDocuments(
  hits: KnowledgeHit[],
  filter: DocumentFilter,
): SourceItem[] {
  return normalizeScores(documentHits(hits, filter).map(toItem));
}

/** The same documents, each hit widened to the statement it was cut from in the stored document (FR13.10); a document the layer no longer holds, or could not hand back, keeps its chunks. */
export async function widenedDocuments(
  hits: KnowledgeHit[],
  filter: DocumentFilter,
  stored: (path: string) => Promise<string | null>,
): Promise<SourceItem[]> {
  const documents = await Promise.all(
    documentHits(relevantHits(hits), filter).map(async (document) => {
      const whole = await stored(document.path);

      return whole === null ? document : widened(document, whole);
    }),
  );

  return normalizeScores(documents.map(toItem));
}

function widened(document: DocumentHits, content: string): DocumentHits {
  const chunks = [...document.chunks].sort((a, b) => a.seq - b.seq);
  const texts = widenedChunks(
    withoutLocation(content),
    chunks.map((chunk) => chunk.text),
  );

  return {
    ...document,
    chunks: texts.map((text, seq) => ({ seq, text })),
  };
}

function documentHits(
  hits: KnowledgeHit[],
  filter: DocumentFilter,
): DocumentHits[] {
  const byPath = new Map<string, DocumentHits>();

  for (const hit of hits) {
    addHit(byPath, hit, filter);
  }

  return [...byPath.values()].slice(0, filter.limit);
}

/** The hits a context section reads: those within RELEVANCE_FLOOR of the best document hit; a search answers every hit. */
function relevantHits(hits: KnowledgeHit[]): KnowledgeHit[] {
  const floor = RELEVANCE_FLOOR * bestDocumentScore(hits);

  return hits.filter((hit) => hit.score >= floor);
}

/** The best score of any `docs` document hit, whatever its content type, so a section of weak ADRs is not judged against its own best. */
function bestDocumentScore(hits: KnowledgeHit[]): number {
  return Math.max(
    0,
    ...hits.filter((hit) => docPathIn(hit) !== null).map((hit) => hit.score),
  );
}

function addHit(
  byPath: Map<string, DocumentHits>,
  hit: KnowledgeHit,
  filter: DocumentFilter,
): void {
  const kept = keptDocument(hit, filter);

  if (!kept) {
    return;
  }
  const found = byPath.get(kept.path) ?? {
    ...kept,
    score: hit.score,
    chunks: [],
  };

  byPath.set(kept.path, found);
  found.chunks.push({ seq: hit.seq, text: withoutLocation(hit.text) });
}

/** The file and content type of a hit the section keeps: a `doc:<path>` document of the `docs` kind, of a file the section's content types cover. */
function keptDocument(
  hit: KnowledgeHit,
  filter: DocumentFilter,
): { path: string; contentType: string } | null {
  const path = docPathIn(hit);
  const contentType = path ? classifyFile(path) : null;

  return path && contentType && filter.types.has(contentType)
    ? { path, contentType }
    : null;
}

function docPathIn(hit: KnowledgeHit): string | null {
  return hit.kind === "docs" && hit.key ? docPathOf(hit.key) : null;
}

function toItem(document: DocumentHits): SourceItem {
  const texts = [...document.chunks]
    .sort((a, b) => a.seq - b.seq)
    .map((chunk) => chunk.text.trim());

  return mkItem([...new Set(texts)].join("\n"), {
    source_path: document.path,
    content_type: document.contentType,
    score: document.score,
  });
}
