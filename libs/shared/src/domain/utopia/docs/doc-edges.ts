// The links of one spec, ADR or other document as an edge set (re-cinq/utopia RC-055), keyed `doc:<path>`: each statement `validated_by` the test a written link names, `implemented_by` the code it links, `decided_by` the ADR it cites, at the node level edges/edge-assumptions.ts decides; at `file-lines` the statement end is the document with the statement's own lines (`statementLineSpans`) and its name as the reference, the far end the linked file with the line its link cites and, as the reference, the test's name or the hash a code link cites its line by. A link only a test's anchor makes is its test file's outcome set (test-coverage/test-file-edges.ts), never this one.

import {
  linksForStatements,
  resolveLinkPath,
  symbolOfLabel,
  type SpecLinkRef,
} from "../../spec-link-parser.js";
import {
  statementLineSpans,
  type Statement as DocStatement,
} from "../../spec-segment.js";
import type { LineSpanOf } from "../../spec-sentence-lines.js";
import { fileName } from "../names.js";
import {
  edgeNodes,
  edgeOf,
  type EdgeNodes,
  type EdgeRelation,
  type Placed,
} from "../edges/edge-assumptions.js";
import { writtenAsEdges, type EdgePhases } from "../edges/edge-phases.js";
import { linksByRelation } from "./doc-links.js";
import {
  edgeSetOf,
  type Edge,
  type EdgeSet,
  setKeyPart,
} from "../edges/edge-sets.js";
import {
  linkedTest,
  namesOf,
  type DocNames,
  type DocStatementsInput,
} from "./doc-statements.js";

export const DOC_RELATIONS: readonly EdgeRelation[] = [
  "validated_by",
  "implemented_by",
  "decided_by",
];

export function docEdgeSetKey(path: string): string {
  return `doc:${setKeyPart(path)}`;
}

/** Whether a set key, whole, shortened or numbered as a part, is a document's set: a test file's keys start with `test:`. */
export function isDocSetKey(key: string): boolean {
  return key.startsWith("doc:");
}

/** The document's set: the links of every relation written as edges, none for the others. */
export function docEdgeSet(
  input: DocStatementsInput,
  phases: EdgePhases,
  nodes: EdgeNodes = edgeNodes(),
): EdgeSet {
  const linked = linksForStatements(input.content);
  const names = namesOf(
    input,
    linked.map(({ statement }) => statement),
  );
  const asEdges = (relation: EdgeRelation) => writtenAsEdges(phases, relation);
  const spans = statementLineSpans(input.content);
  const edges = linked.flatMap(({ statement, testLinks }) =>
    statementEdges({ names, nodes, asEdges, spans }, statement, testLinks),
  );

  return edgeSetOf(docEdgeSetKey(input.path), edges);
}

interface EdgeContext {
  names: DocNames;
  nodes: EdgeNodes;
  asEdges(relation: EdgeRelation): boolean;
  /** Each statement's own lines, by ordinal. */
  spans: readonly LineSpanOf[];
}

function statementEdges(
  context: EdgeContext,
  statement: DocStatement,
  testLinks: SpecLinkRef[],
): Edge[] {
  const subject = statementEnd(context, statement);
  const links = linksByRelation(
    context.names,
    statement.text,
    testLinks,
    (relation) => !context.asEdges(relation),
  );

  return [
    ...links.validated_by.flatMap((link) => testEdge(context, subject, link)),
    ...links.implemented_by.map((link) => codeEdge(context, subject, link)),
    ...links.decided_by.map((path) => adrEdge(context, subject, path)),
  ];
}

function adrEdge({ names }: EdgeContext, subject: Placed, path: string): Edge {
  const end = { name: fileName(names.repo, path), kind: "Adr" };

  return edgeOf(subject, "decided_by", { end });
}

function statementEnd(
  { names, nodes, spans }: EdgeContext,
  statement: DocStatement,
): Placed {
  const named = names.statements.get(statement.ordinal);
  const line = statement.line ?? 1;
  const span = spans.at(statement.ordinal) ?? { line, endLine: line };

  return nodes.statement({
    repo: names.repo,
    path: names.path,
    kindWord: names.kindWord,
    name: named?.name ?? "",
    lines: [span.line, span.endLine],
  });
}

function testEdge(
  { names, nodes }: EdgeContext,
  subject: Placed,
  written: SpecLinkRef,
): Edge[] {
  const linked = linkedTest(names, written);

  if (linked === null) {
    return [];
  }
  const { path, title, line } = linked;
  const lines = line === null ? {} : { lines: [line, line] as const };
  const test = nodes.test({ repo: names.repo, path, title, ...lines });

  return [edgeOf(subject, "validated_by", test)];
}

function codeEdge(
  { names, nodes }: EdgeContext,
  subject: Placed,
  link: SpecLinkRef,
): Edge {
  const symbol = symbolOfLabel(link.label);

  return edgeOf(
    subject,
    "implemented_by",
    nodes.code({
      repo: names.repo,
      path: resolveLinkPath(link.path, names.path),
      ...(symbol === null ? {} : { symbol }),
      ...(link.line === null ? {} : { lines: [link.line, link.line] }),
      ...(link.hash === null ? {} : { hash: link.hash }),
    }),
  );
}
