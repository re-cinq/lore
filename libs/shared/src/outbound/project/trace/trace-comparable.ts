// What two answers of a trace read are compared on: each read's answer with the ids each store mints set aside, keyed by what names a thing in both stores, so a missing statement is one difference and not a shift of every one after it.

import { createHash } from "node:crypto";
import { isRecord } from "../../../lib/is-record.js";
import type {
  TraceDocument,
  TraceLinkRef,
  TraceStatement,
} from "../../../domain/spec-trace/assemble-trace-document.js";
import { mergeRanges } from "../../../domain/spec-trace/line-range.js";
import {
  graphNodeKey as nodeKey,
  isStatementNode,
  normalizedWords,
  rankOf,
  type StatementRanks,
} from "./trace-statement-ranks.js";
import type { SpecGraphNode } from "../../spec-trace/spec-graph.js";
import type { LinkedStatement } from "../../spec-trace/statements-at.js";
import type {
  CodeCaller,
  CoveringTest,
  GlobalDocEntry,
  GraphContextBlock,
  SpecGraph,
  SpecRing,
} from "./trace-port.js";

type Keyed<T> = Record<string, T>;

/** Each answer under its key; a key met again is suffixed `#2`, `#3`, … in order. */
export function keyedBy<T>(
  answers: T[],
  keyOf: (answer: T) => string,
): Keyed<T> {
  const keyed: Keyed<T> = {};

  for (const answer of answers) {
    keyed[freeKey(keyed, keyOf(answer))] = answer;
  }

  return keyed;
}

function freeKey(keyed: Keyed<unknown>, key: string): string {
  let free = key;

  for (let seen = 2; free in keyed; seen++) {
    free = `${key}#${seen}`;
  }

  return free;
}

export function comparablePaths(paths: string[]): Keyed<string> {
  return keyedBy(paths, (path) => path);
}

export function comparableSummaries<T extends { filePath: string }>(
  summaries: T[],
): Keyed<T> {
  return keyedBy(summaries, (summary) => summary.filePath);
}

export function comparableEntries(
  entries: GlobalDocEntry[],
): Keyed<GlobalDocEntry> {
  return keyedBy(entries, (entry) => `${entry.repo}:${entry.filePath}`);
}

/** A document by its sections' headings and its statements' content: a statement is named by its section, kind and words, so one a store lacks is one difference and not a shift of every later ordinal. Coverage is left out, being counted from the statements; a test link is compared by its file alone, since Dgraph keeps one test node per file. */
export function comparableDocument(document: TraceDocument) {
  const headingOf = new Map(document.sections.map((s) => [s.uid, s.heading]));

  return {
    filePath: document.filePath,
    title: document.title,
    description: document.description,
    sections: keyedBy(
      document.sections.map(({ heading, ordinal }) => ({ heading, ordinal })),
      (section) => section.heading,
    ),
    statements: keyedBy(
      document.statements.map((s) => comparableStatement(s, headingOf)),
      ({ section, kind, words }) => `${section} | ${kind} | ${words}`,
    ),
  };
}

function comparableStatement(
  statement: TraceStatement,
  headingOf: Map<string, string>,
) {
  const { kind, testability, state, violated } = statement;

  return {
    section: headingOf.get(statement.sectionUid ?? ""),
    kind,
    words: normalizedWords(statement.text),
    testability,
    state,
    violated,
    links: comparablePaths(sortedKeys(statement.links, linkKey)),
  };
}

/** A source by its length and digest, so a difference never logs the document's text; null where a store holds none. */
export function comparableSource(source: string | null) {
  return source === null
    ? null
    : {
        length: source.length,
        sha256: createHash("sha256").update(source).digest("hex"),
      };
}

function sortedKeys<T>(links: T[], keyOf: (link: T) => string): string[] {
  return links.map(keyOf).sort();
}

function linkKey(link: TraceLinkRef): string {
  return link.kind === "test"
    ? `test ${link.label} ${link.path}`
    : `${link.kind} ${link.label} ${link.path} ${link.line ?? ""}`;
}

/** A ring's sections by heading and its statements by section and text, statements with the same text taken in ordinal order, never in the order a store returns them in. */
export function comparableRing(ring: SpecRing) {
  const headingOf = new Map(ring.sections.map((s) => [s.uid, s.heading]));

  return {
    sections: keyedBy(
      ring.sections.map(ringSectionOf),
      ({ heading }) => heading,
    ),
    statements: rankedApart(
      inOrdinalOrder(ring.statements).map(({ sectionUid, tested, text }) => ({
        section: headingOf.get(sectionUid),
        tested,
        text,
      })),
      ({ section, text }) => `${section} | ${text}`,
    ),
  };
}

/** Each answer under its key, the second and later with one key under `[key, rank]`, so the rank is a field of its own and no answer whose own words end in `#2` takes another's place. */
function rankedApart<T>(answers: T[], keyOf: (answer: T) => string): Keyed<T> {
  const seen = new Map<string, number>();

  return Object.fromEntries(
    answers.map((answer) => {
      const key = keyOf(answer);
      const rank = (seen.get(key) ?? 0) + 1;

      seen.set(key, rank);

      return [rank === 1 ? key : JSON.stringify([key, rank]), answer];
    }),
  );
}

/** Statements in their document's order where the store gives it, a statement without an ordinal staying where the store put it among those that have none. */
function inOrdinalOrder<T extends { ordinal?: number }>(statements: T[]): T[] {
  return [...statements].sort(
    (left, right) => (left.ordinal ?? -1) - (right.ordinal ?? -1),
  );
}

function ringSectionOf({
  heading,
  total,
  tested,
}: SpecRing["sections"][number]) {
  return { heading, total, tested };
}

/** A graph's nodes by what they are, and its links between those same keys, so two statements of one spec with the same words, the second keyed apart by its rank, each keep their own links; a test node by its file alone, as for the document. Statements with the same words are told apart by their rank in the whole document, which the Utopia graph carries and `ranks` gives for a store's documents read, else by their ordinal among the ones the graph holds, never by the order a store returns them in. The files a test covers, and their `covers` edges, are left out: the Utopia adapter does not draw them yet. */
export function comparableGraph(
  graph: SpecGraph,
  ranks: StatementRanks = new Map(),
) {
  const drawn = withoutCoverage(graph);
  const keyOf = nodeKeysOf(drawn.nodes, ranks);
  const linkKeyOf = (link: SpecGraph["links"][number]) =>
    `${keyOf.get(link.source)} ${link.kind} ${keyOf.get(link.target)}`;

  return {
    nodes: Object.fromEntries(
      drawn.nodes.map((node) => [keyOf.get(node.id), comparableNode(node)]),
    ),
    links: comparablePaths(sortedKeys(drawn.links, linkKeyOf)),
  };
}

/** Every node's key by its id. A statement or criterion is keyed by its spec and words and, from the second on, by its rank among the statements with those words as a field of its own, so no statement's words can read as another's rank: the rank its graph gives, else the one `ranks` gives, else its place among the graph's statements with those words in ordinal order. */
function nodeKeysOf(
  nodes: SpecGraphNode[],
  ranks: StatementRanks,
): Map<string, string> {
  const inGraph = ranksInGraph(nodes);
  const keyOf = (node: SpecGraphNode) => {
    const rank = node.rank ?? rankOf(node, ranks) ?? inGraph.get(node.id) ?? 1;

    return isStatementNode(node) && rank > 1
      ? JSON.stringify([nodeKey(node), rank])
      : nodeKey(node);
  };
  const keyed = Object.entries(keyedBy(nodes, keyOf));

  return new Map(keyed.map(([key, node]) => [node.id, key]));
}

/** Each statement's place among the graph's statements with its key, in ordinal order, by its id. */
function ranksInGraph(nodes: SpecGraphNode[]): Map<string, number> {
  const seen = new Map<string, number>();
  const inPlace = nodes
    .filter(isStatementNode)
    .sort((left, right) => (left.ordinal ?? -1) - (right.ordinal ?? -1));

  return new Map(
    inPlace.map((node) => {
      const rank = (seen.get(nodeKey(node)) ?? 0) + 1;

      seen.set(nodeKey(node), rank);

      return [node.id, rank];
    }),
  );
}

/** The graph without its `covers` edges and the nodes only those edges reach. */
function withoutCoverage(graph: SpecGraph): SpecGraph {
  const links = graph.links.filter((link) => link.kind !== "covers");
  const coverage = graph.links.filter((link) => link.kind === "covers");
  const linked = endpointsOf(links);
  const covered = endpointsOf(coverage);

  return {
    nodes: graph.nodes.filter(
      (node) => linked.has(node.id) || !covered.has(node.id),
    ),
    links,
  };
}

function endpointsOf(links: SpecGraph["links"]): Set<string> {
  return new Set(links.flatMap((link) => [link.source, link.target]));
}

function comparableNode(node: SpecGraphNode): Omit<SpecGraphNode, "id"> {
  const { type, label, path, line, endLine, detail } = node;

  return type === "TestChunk" || type === "File"
    ? { type, label, path }
    : { type, label, path, line, endLine, detail };
}

/** The statements reaching a span by their words, each with how it reaches the span. */
export function comparableStatementsAt(statements: LinkedStatement[]) {
  return keyedBy(
    statements.map(({ text, via }) => ({ words: normalizedWords(text), via })),
    ({ words }) => words,
  );
}

/** The covering test files by path, each with its statement's words and its ranges merged: Dgraph keeps one coverage record per test file, Utopia one range list per test, so the same lines can come in other pieces. */
export function comparableCoveringTests(tests: CoveringTest[]) {
  return keyedBy(
    tests.map(({ testFile, statement, ranges }) => ({
      testFile,
      statement: statement === undefined ? null : normalizedWords(statement),
      ranges: JSON.stringify(mergeRanges(ranges)),
    })),
    ({ testFile }) => testFile,
  );
}

/** The definitions on the far side of a call edge by file and symbol, each with its first line. */
export function comparableCallers(callers: CodeCaller[]) {
  return keyedBy(
    callers.map(({ filePath, symbol, startLine }) => ({
      definition: `${filePath}#${symbol}`,
      startLine,
    })),
    ({ definition }) => definition,
  );
}

/** A graph-context block by its statements' spec, section and words, statements with the same words taken in ordinal order, the ids each store mints set aside, and the ADRs and tests it cites in any order. */
export function comparableGraphContext(block: GraphContextBlock) {
  return {
    truncated: block.truncated,
    adrRefs: comparablePaths([...block.adrRefs].sort()),
    testSelectors: comparablePaths([...block.testSelectors].sort()),
    statements: rankedApart(
      inOrdinalOrder(block.statements).map((statement) => ({
        spec: statement.specPath,
        section: statement.section,
        words: normalizedWords(statement.statementText),
        signal: statement.signal,
        adrs: comparablePaths(adrPathsOf(statement)),
        tests: comparablePaths([...statement.testSelectors].sort()),
      })),
      ({ spec, section, words }) => `${spec} | ${section} | ${words}`,
    ),
  };
}

function adrPathsOf(statement: GraphContextBlock["statements"][number]) {
  const paths = statement.adrs.map((adr) => adr.path);

  return paths.sort();
}

/** Every place two comparable answers differ, as `<where>: lore <value>, utopia <value>`. */
export function differencesBetween(
  lore: unknown,
  utopia: unknown,
  at = "$",
): string[] {
  if (isRecord(lore) && isRecord(utopia)) {
    const keys = new Set([...Object.keys(lore), ...Object.keys(utopia)]);

    return [...keys].flatMap((key) =>
      differencesBetween(lore[key], utopia[key], `${at}.${key}`),
    );
  }

  return Object.is(lore, utopia)
    ? []
    : [`${at}: lore ${JSON.stringify(lore)}, utopia ${JSON.stringify(utopia)}`];
}
