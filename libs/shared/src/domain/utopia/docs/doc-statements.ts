// The statements of one spec, ADR or other markdown document as Utopia statement items, one per statement (its text, Section contains Statement, validated_by Tests, implemented_by SourceFiles, decided_by Adrs), each under Utopia's push limits. The document itself travels as text (doc-text.ts).

import {
  linksForStatements,
  resolveLinkPath,
  splitHashedLabel,
  symbolOfLabel,
  type SpecLinkRef,
} from "../../spec-link-parser.js";
import type { Statement as DocStatement } from "../../spec-segment.js";
import { enforceTrue } from "../../../lib/enforce.js";
import { stripCoverageLinks } from "../../spec-link-strip.js";
import { testTitleAt } from "../../spec-trace/test-declarations.js";
import { resolveAnchorLine } from "../../spec-trace/resolve-anchor-line.js";
import {
  cutText,
  joinFragments,
  splitToFit,
  type Fragment,
} from "../fragments.js";
import {
  blobUrl,
  definitionName,
  fileName,
  namedStatements,
  testName,
} from "../names.js";
import { sectionsOf, type SectionRef } from "./doc-sections.js";
import { linksByRelation } from "./doc-links.js";

export { adrPathsOf } from "./doc-links.js";
import {
  attribute,
  knownAs,
  relation,
  type Entity,
  type Statement,
  type StatementItem,
} from "../statements.js";
import type {
  KnowledgeDocKind,
  KnowledgeDocument,
} from "../../knowledge-items.js";

export type { LeftOut } from "./doc-links.js";
import type { LeftOut } from "./doc-links.js";

const NONE_LEFT_OUT: LeftOut = () => false;

/** A document of `repo`; its `commitTime` is the `doc:` item's doc_time, never a statement's. */
export interface DocStatementsInput extends KnowledgeDocument {
  repo: string;
  /** Linked test files' source at the commit, by repo path: a hashed link is read at the line its hash now sits on, and a link whose label is no title is named by the test declared there. */
  testSources?: ReadonlyMap<string, string>;
}

export interface DocNames {
  repo: string;
  path: string;
  doc: string;
  /** The document's own class, so every place that names it names one entity. */
  kindWord: string;
  blob: string;
  testSources: ReadonlyMap<string, string>;
  /** Every statement's name and item id by its ordinal, named from the whole document. */
  statements: ReadonlyMap<number, { name: string; itemId: string }>;
}

const DOC_KIND_WORD = {
  spec: "Spec",
  adr: "Adr",
  doc: "Doc",
} as const satisfies Record<KnowledgeDocKind, string>;

export type MirroredDocKind = KnowledgeDocKind;

/** The items of the document's statements alone: each statement's text, its tests, source files and ADRs. They carry no doc_time: a commit that edits one statement would date every other one anew, and Utopia re-extracts an item whose bytes changed. */
export function statementItems(
  input: DocStatementsInput,
  leftOut: LeftOut = NONE_LEFT_OUT,
): StatementItem[] {
  const linked = linksForStatements(input.content);
  const names = namesOf(
    input,
    linked.map(({ statement }) => statement),
  );
  const sections = sectionsOf(input.content, names.doc);

  return linked.flatMap(({ statement, testLinks }) =>
    itemsOfStatement(names, sections, statement, { testLinks, leftOut }),
  );
}

export function namesOf(
  input: DocStatementsInput,
  statements: DocStatement[],
): DocNames {
  return {
    repo: input.repo,
    path: input.path,
    doc: fileName(input.repo, input.path),
    kindWord: DOC_KIND_WORD[input.kind],
    blob: blobUrl(input.repo),
    testSources: input.testSources ?? new Map(),
    statements: namedStatements(input.repo, input.path, statements),
  };
}

function itemsOfStatement(
  names: DocNames,
  sections: SectionRef[],
  statement: DocStatement,
  links: StatementLinks,
): StatementItem[] {
  const named = names.statements.get(statement.ordinal);

  enforceTrue(named, Error, `no name for statement ${statement.ordinal}`);
  const { name, itemId } = named;
  const head = statementHead(
    names,
    containerOf(names, sections, statement),
    name,
    statement,
  );
  const parts = statementParts(names, name, statement, links);

  return splitToFit(itemId, parts, (part) => joinFragments(head, part));
}

/** The statement's place: its line, and its ordinal, which its name no longer carries. */
function statementHead(
  names: DocNames,
  container: Entity,
  name: string,
  statement: DocStatement,
): Fragment {
  const line = statement.line ?? 1;

  return {
    e: [container, [name, "Statement", true]],
    s: [
      relation(container[0], "contains", name),
      attribute(name, "line_start", String(line)),
      attribute(name, "ordinal", String(statement.ordinal)),
      attribute(name, "permalink", `${names.blob}/${names.path}#L${line}`),
    ],
  };
}

/** The section the statement sits under: the last heading before its line, or the document itself for text before any heading. */
function containerOf(
  names: DocNames,
  sections: SectionRef[],
  statement: DocStatement,
): Entity {
  const line = statement.line ?? 1;
  const section = sections.filter((candidate) => candidate.line < line).at(-1);

  return section
    ? [section.name, "Section", true]
    : [names.doc, names.kindWord, true];
}

interface StatementLinks {
  testLinks: SpecLinkRef[];
  leftOut: LeftOut;
}

/** The words go first, so a statement split across items carries them on its first item alone; a relation left to the edges is left out. */
function statementParts(
  names: DocNames,
  statement: string,
  docStatement: DocStatement,
  { testLinks, leftOut }: StatementLinks,
): Fragment[] {
  const links = linksByRelation(names, docStatement.text, testLinks, leftOut);

  return [
    textFragment(statement, docStatement.text),
    ...links.validated_by.flatMap((link) =>
      testFragment(names, statement, link),
    ),
    ...links.implemented_by.map((link) => codeFragment(names, statement, link)),
    ...links.decided_by.map((adrPath) =>
      adrFragment(names, statement, adrPath),
    ),
  ];
}

function textFragment(name: string, text: string): Fragment {
  return { e: [], s: [attribute(name, "text", pushedText(text))] };
}

/** Utopia searches and cites these words: the links are traceability the relations already carry. */
function pushedText(text: string): string {
  return cutText(stripCoverageLinks(text));
}

/** The test the link names, or nothing when neither its label nor the source at its anchor gives the test's title. A hashed link's anchor is the line carrying its hash, wherever the test moved. */
function testFragment(
  names: DocNames,
  statement: string,
  written: SpecLinkRef,
): Fragment[] {
  const linked = linkedTest(names, written);

  return linked === null ? [] : [titledTestFragment(names, statement, linked)];
}

/** The test a written link names: its file, its title, and the line its hash now sits on; null when neither its label nor the source at its anchor gives the title. */
export function linkedTest(
  names: DocNames,
  written: SpecLinkRef,
): { path: string; title: string; line: number | null } | null {
  const path = resolveLinkPath(written.path, names.path);
  const line = resolveAnchorLine(written, names.testSources.get(path) ?? null);
  const title = labelTitle(written.label) ?? sourceTitle(names, path, line);

  return title === null ? null : { path, title, line };
}

function titledTestFragment(
  names: DocNames,
  statement: string,
  linked: { path: string; title: string; line: number | null },
): Fragment {
  const test = testName(names.repo, linked.path, linked.title);
  const anchor = linked.line === null ? "" : `#L${linked.line}`;

  return {
    e: [[test, "Test", true]],
    s: [
      relation(statement, "validated_by", test),
      attribute(test, "title", linked.title),
      attribute(test, "path", linked.path),
      ...lineStartOf(test, linked.line),
      attribute(test, "permalink", `${names.blob}/${linked.path}${anchor}`),
    ],
  };
}

/** A `file.test.ts:21` or bare `file.test.ts` label names where a test stands, not what it is called. */
const FILE_LINE_LABEL = /^[^\s:]+(?::\d+|\.[A-Za-z0-9]+)$/;

/** The label after "validated by", its `@hash` and backticks dropped; null when that leaves nothing, a `file:line` or a file name. */
function labelTitle(label: string): string | null {
  const { text } = splitHashedLabel(label);
  const title = text
    .replace(/^validated by\b\s*/i, "")
    .replace(/^`(.*)`$/, "$1")
    .trim();

  return title === "" || FILE_LINE_LABEL.test(title) ? null : title;
}

function sourceTitle(
  names: DocNames,
  path: string,
  line: number | null,
): string | null {
  const source = names.testSources.get(path);

  return source === undefined || line === null
    ? null
    : testTitleAt(source, line);
}

/** The test files a link needs read, once each in link order: one whose label gives no title, or that carries a hash to find its line by. The files {@link DocStatementsInput.testSources} needs. */
export function testPathsToRead(
  input: Pick<DocStatementsInput, "path" | "content">,
): string[] {
  const paths = linksForStatements(input.content)
    .flatMap(({ testLinks }) => testLinks)
    .filter((link) => link.hash !== null || labelTitle(link.label) === null)
    .map((link) => resolveLinkPath(link.path, input.path));

  return [...new Set(paths)];
}

function lineStartOf(test: string, line: number | null): Statement[] {
  return line === null ? [] : [attribute(test, "line_start", String(line))];
}

/** A code link labelled with a symbol names the definition the statement is implemented by, which its file defines; one labelled otherwise names the file. */
function codeFragment(
  names: DocNames,
  statement: string,
  link: SpecLinkRef,
): Fragment {
  const path = resolveLinkPath(link.path, names.path);
  const file = fileName(names.repo, path);
  const symbol = symbolOfLabel(link.label);

  return symbol === null
    ? {
        e: [[file, "SourceFile", true]],
        s: [
          relation(statement, "implemented_by", file),
          attribute(file, "path", path),
        ],
      }
    : definitionFragment(names, statement, { file, path, symbol });
}

function definitionFragment(
  names: DocNames,
  statement: string,
  linked: { file: string; path: string; symbol: string },
): Fragment {
  const definition = definitionName(names.repo, linked.path, linked.symbol);

  return {
    e: [
      [linked.file, "SourceFile", true],
      [definition, "CodeDefinition", true],
    ],
    s: [
      relation(statement, "implemented_by", definition),
      relation(linked.file, "defines", definition),
      attribute(definition, "symbol", linked.symbol),
      knownAs(definition, linked.symbol),
      attribute(linked.file, "path", linked.path),
    ],
  };
}

function adrFragment(
  names: DocNames,
  statement: string,
  adrPath: string,
): Fragment {
  const adr = fileName(names.repo, adrPath);

  return {
    e: [[adr, "Adr", true]],
    s: [relation(statement, "decided_by", adr)],
  };
}
