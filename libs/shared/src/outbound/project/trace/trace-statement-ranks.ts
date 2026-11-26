// How the two stores' graphs tell statements with the same words apart: by the place each holds among its document's statements with those words, counted over the whole document, linked or not. The Utopia graph carries that rank where words recur, since it is derived from the whole documents; Dgraph's documents are read for the specs where its graph holds a statement past the first.

import type { TraceDocument } from "../../../domain/spec-trace/assemble-trace-document.js";
import { mapWithLimit } from "../../../lib/concurrency/map-with-limit.js";
import type { SpecGraphNode } from "../../spec-trace/spec-graph.js";
import type { SpecGraph } from "./trace-port.js";

const CRITERION = "acceptance-criterion";

/** How many of one store's documents a comparison reads at once. */
export const RANK_READ_LIMIT = 4;

/** Statements and criteria of the documents by `<path>|<ordinal>`: 1 for the first one with its words in its document, 2 for the second, counted over every statement of the document. */
export type StatementRanks = ReadonlyMap<string, number>;

interface Ranked {
  place: string;
  words: string;
  rank: number;
}

/** The rank of every statement of the documents. */
export function statementRanks(documents: TraceDocument[]): StatementRanks {
  return new Map(
    documents.flatMap(ranksIn).map(({ place, rank }) => [place, rank]),
  );
}

/** The rank of each statement whose words recur in its document; one left out stands alone with its words. */
export function recurringRanks(documents: TraceDocument[]): StatementRanks {
  const ranked = documents.flatMap(ranksIn);
  const recurring = new Set(
    ranked.filter(({ rank }) => rank > 1).map(({ words }) => words),
  );

  return new Map(
    ranked
      .filter(({ words }) => recurring.has(words))
      .map(({ place, rank }) => [place, rank]),
  );
}

function ranksIn(document: TraceDocument): Ranked[] {
  const seen = new Map<string, number>();
  const inOrder = [...document.statements].sort(
    (left, right) => left.ordinal - right.ordinal,
  );

  return inOrder.map((statement) => {
    const words = `${document.filePath} ${statement.kind === CRITERION} ${normalizedWords(statement.text)}`;
    const rank = (seen.get(words) ?? 0) + 1;

    seen.set(words, rank);

    return {
      place: placeKey(document.filePath, statement.ordinal),
      words,
      rank,
    };
  });
}

function placeKey(path: string | undefined, ordinal: number): string {
  return `${path}|${ordinal}`;
}

/** A graph node's rank in its document, none for a node the ranks do not place. */
export function rankOf(
  node: SpecGraphNode,
  ranks: StatementRanks,
): number | undefined {
  return node.ordinal === undefined
    ? undefined
    : ranks.get(placeKey(node.path, node.ordinal));
}

/** The specs whose Dgraph document is read to rank its statements: every spec where the Dgraph graph holds a statement or criterion past its document's first, since only the whole document says whether the same words stand above it; the Utopia graph carries its own ranks. A statement only one store holds still shifts no key, as FR21.7 asks. */
export function specsToRank(lore: SpecGraph): string[] {
  const statements = lore.nodes.filter(isStatementNode);
  const pastFirst = statements
    .filter(isPlaced)
    .filter((node) => node.ordinal > 0);

  return [...new Set(pastFirst.map((node) => node.path))];
}

function isPlaced(
  node: SpecGraphNode,
): node is SpecGraphNode & { path: string; ordinal: number } {
  return node.ordinal !== undefined && node.path !== undefined;
}

/** The ranks of the statements of the given specs in one store's documents, a few documents read at a time; no read when there are none. */
export async function ranksOf(
  paths: string[],
  documentOf: (path: string) => Promise<TraceDocument>,
): Promise<StatementRanks> {
  return paths.length === 0
    ? new Map()
    : statementRanks(await mapWithLimit(paths, RANK_READ_LIMIT, documentOf));
}

/** A graph node by what it is: a statement or criterion by its spec and words. */
export function graphNodeKey(node: Omit<SpecGraphNode, "id">): string {
  const named = `${node.type} ${node.path ?? node.label}`;

  return isStatementNode(node) ? `${named} ${node.detail}` : named;
}

export function isStatementNode(node: Pick<SpecGraphNode, "type">): boolean {
  return node.type === "Statement" || node.type === "AcceptanceCriterion";
}

export function normalizedWords(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
