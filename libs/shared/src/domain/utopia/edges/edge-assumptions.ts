// The two decisions of re-cinq/utopia RC-055, each in one place, so another answer changes this file and the tests that pin it, not every writer and reader.

import { definitionName, fileName, testName } from "../names.js";
import { testRefOf } from "./edge-refs.js";
import type { Edge, EdgeEnd, EdgeLines } from "./edge-sets.js";

/** Which relations may be written as edges. RC-055 accepts a relation declared `eternal` with no phrase bound to it, so an edge and a statement never share a fact. Every relation below is `eternal` in Lore's ontology (lore-ontology.ttl); unbinding its phrase is a step of the switch-over (docs/building-lore/utopia-edge-switchover.md). `contains`, `defines` and `references` stay statements: they join sections, statements and definitions, which the file-and-lines level has no node for, and `callers` reads `references` between definitions. */
export const EDGE_RELATIONS = [
  "covers",
  "validated_by",
  "violated_by",
  "implemented_by",
  "decided_by",
] as const;

export type EdgeRelation = (typeof EDGE_RELATIONS)[number];

export type NodeLevel = "file-lines" | "definitions";

/** Which nodes an edge joins. Agreed on 2026-12-12 (ADR-052): files, with the lines each end relates on the edge (`file-lines`). The level not chosen keeps tests, statements and definitions as nodes (`definitions`), the shape the statement items have today. */
export const NODE_LEVEL: NodeLevel = "file-lines";

/** One end of an edge, the lines of it the edge relates, when the node level carries lines, and the reference that names what stands there: the statement's name, the test's name, or the hash of the code line a link cites. A level whose nodes are the statements, tests and definitions themselves carries neither. */
export interface Placed {
  end: EdgeEnd;
  lines?: EdgeLines;
  ref?: string;
}

/** Where a statement of a document stands: its document, the document's kind word, the name its statement item gives it, and its lines. */
export interface StatementPlace {
  repo: string;
  path: string;
  kindWord: string;
  name: string;
  lines: EdgeLines;
}

/** Where a test stands: its file, its title, and its lines when the runner gave them. */
export interface TestPlace {
  repo: string;
  path: string;
  title: string;
  lines?: EdgeLines;
}

/** Where code stands: its file, the definition a link names when it names one, the lines, and the content hash of the line a link cites when the link carries one. */
export interface CodePlace {
  repo: string;
  path: string;
  symbol?: string;
  lines?: EdgeLines;
  hash?: string;
}

/** How each kind of place becomes an edge's end at one node level. */
export interface EdgeNodes {
  level: NodeLevel;
  statement(place: StatementPlace): Placed;
  test(place: TestPlace): Placed;
  code(place: CodePlace): Placed;
}

const FILE_LINES: EdgeNodes = {
  level: "file-lines",
  statement: ({ repo, path, kindWord, name, lines }) => ({
    end: { name: fileName(repo, path), kind: kindWord },
    lines,
    ...(name === "" ? {} : { ref: name }),
  }),
  test: ({ repo, path, title, lines }) =>
    placed(fileName(repo, path), lines, testRef(repo, path, title)),
  code: ({ repo, path, lines, hash }) =>
    placed(fileName(repo, path), lines, hash),
};

/** The reference of a test: the name its items give it, `<repo>:<file>::<title>`, in the one form a test is identified by, shortened with a hash when it is over a reference's bytes ({@link testRefOf}). */
export function testRef(repo: string, path: string, title: string): string {
  return testRefOf(testName(repo, path, title));
}

const DEFINITIONS: EdgeNodes = {
  level: "definitions",
  statement: ({ name }) => ({ end: { name, kind: "Statement" } }),
  test: ({ repo, path, title }) => ({
    end: { name: testName(repo, path, title), kind: "Test" },
  }),
  code: ({ repo, path, symbol }) => ({
    end:
      symbol === undefined
        ? { name: fileName(repo, path), kind: "SourceFile" }
        : { name: definitionName(repo, path, symbol), kind: "CodeDefinition" },
  }),
};

export function edgeNodes(level: NodeLevel = NODE_LEVEL): EdgeNodes {
  return level === "file-lines" ? FILE_LINES : DEFINITIONS;
}

/** The edge between two places; an end's lines and its reference ride on the edge only when its place has them. */
export function edgeOf(
  subject: Placed,
  predicate: EdgeRelation,
  object: Placed,
): Edge {
  return {
    subject: subject.end,
    predicate,
    object: object.end,
    ...(subject.lines ? { subject_lines: subject.lines } : {}),
    ...(object.lines ? { object_lines: object.lines } : {}),
    ...(subject.ref ? { subject_ref: subject.ref } : {}),
    ...(object.ref ? { object_ref: object.ref } : {}),
  };
}

function placed(name: string, lines?: EdgeLines, ref?: string): Placed {
  return {
    end: { name, kind: "SourceFile" },
    ...(lines ? { lines } : {}),
    ...(ref ? { ref } : {}),
  };
}
