// The spec page's document read (`TraceDocument`), derived from what the mirror holds instead of from the graph: the `doc:<path>` text the docs source keeps whole gives the title, the sections, every statement with its kind, testability and links, and the default branch's test report in `pipeline.test_reports` gives the tests that anchor a statement and whether one failed. Nothing here is pushed per statement: the markdown already says it.

import {
  buildIntroOrdinals,
  classifyByHeuristic,
  segmentStatements,
  type Statement as Segment,
} from "../../spec-segment.js";
import { enforceTrue } from "../../../lib/enforce.js";
import { isAcceptanceCriteriaHeading } from "../../spec-trace/acceptance-criteria-heading.js";
import {
  basename,
  coverageOf,
  stateOf,
  type TraceDocument,
  type TraceSection,
  type TraceStatement,
} from "../../spec-trace/assemble-trace-document.js";
import { fileName, statementNames } from "../names.js";
import {
  adrLinksOf,
  anchoredTestsOf,
  codeLinksOf,
  testLinksOf,
  type AnchoredTests,
  type LinkedDefinitions,
  type ReportedRun,
  type SpecsAt,
} from "./mirrored-links.js";

export interface MirroredDocument {
  repo: string;
  path: string;
  /** The `doc:<path>` text as pushed: its location header, a blank line, then the file. */
  text: string;
  /** The ADR documents the base holds: a statement naming ADR-N is decided_by the one numbered N. */
  adrPaths: readonly string[];
  /** The default branch's latest test report, when CI has sent one. */
  run?: ReportedRun;
  /** This spec's markdown at each commit the report's anchors into it were counted at: an anchor names its statement there, never by its ordinal in the text as it stands. */
  specsAt?: SpecsAt;
  /** The definitions of the source files hashed code links cite, which move a link to its line as it stands; a link into a file not given keeps its written line. */
  definitions?: LinkedDefinitions;
}

interface Derivation {
  input: MirroredDocument;
  segments: Segment[];
  /** Every statement's name by its ordinal, as its `stmt:` item names it. */
  names: Map<number, string>;
  sectionUids: Map<string, string>;
  /** The tests the report anchors to each statement, by its name. */
  anchored: Map<string, AnchoredTests>;
}

export function mirroredTraceDocument(input: MirroredDocument): TraceDocument {
  const file = fileOfDocText(input.text);
  const segments = segmentStatements(file);
  const statementSegments = segments.filter(
    (segment) => !isAcceptanceCriteriaHeading(segment.enclosingHeading),
  );
  const sections = sectionsOf(input, statementSegments);
  const statements = statementsOf({
    input,
    segments,
    names: statementNames(input.repo, input.path, segments),
    sectionUids: new Map(sections.map((s) => [s.heading, s.uid])),
    anchored: anchoredTestsOf(input),
  });

  return documentOf(input.path, firstHeading(file), sections, statements);
}

/** The file as it stands: the `doc:` text leads it with `File:`, `Repository:`, `Kind:` and maybe `Status:` and `Amended:` lines, then one blank line. */
export function fileOfDocText(text: string): string {
  const blank = text.indexOf("\n\n");

  return /^File: /.test(text) && blank >= 0 ? text.slice(blank + 2) : text;
}

/** The document's first `# ` heading, which the graph keeps as the spec's title. */
function firstHeading(file: string): string | null {
  return /^#\s+(.+?)\s*$/m.exec(file)?.[1] ?? null;
}

/** One section per distinct heading a statement sits under, in document order, as the graph's projection writes them. */
function sectionsOf(
  input: MirroredDocument,
  statementSegments: Segment[],
): TraceSection[] {
  const headings = new Set(
    statementSegments
      .map((segment) => segment.enclosingHeading)
      .filter((heading): heading is string => heading !== null),
  );

  return [...headings].map((heading, ordinal) => ({
    uid: `${fileName(input.repo, input.path)}#section-${ordinal}`,
    heading,
    ordinal,
  }));
}

function statementsOf(derivation: Derivation): TraceStatement[] {
  const intro = buildIntroOrdinals(derivation.segments);
  const statements = derivation.segments.map((segment) =>
    isAcceptanceCriteriaHeading(segment.enclosingHeading)
      ? criterionOf(derivation, segment)
      : statementOf(derivation, segment, intro),
  );

  return statements.sort((left, right) => left.ordinal - right.ordinal);
}

function statementOf(
  derivation: Derivation,
  segment: Segment,
  intro: Set<number>,
): TraceStatement {
  const { input, sectionUids, anchored, names } = derivation;
  const testability = classifyByHeuristic(segment, intro).testability;
  const tests = anchored.get(names.get(segment.ordinal) ?? "");
  const links = statementLinks(input, segment.text, tests);

  return {
    ...segmentFields(derivation, segment),
    kind: segment.kind,
    testability,
    sectionUid: sectionUids.get(segment.enclosingHeading ?? ""),
    state: stateOf(testability, links),
    ...(tests === undefined ? {} : { violated: tests.violated }),
    links,
  };
}

/** What a statement and a criterion share: the id its `stmt:` item names it by, its ordinal and its words. */
function segmentFields(
  { names }: Derivation,
  segment: Segment,
): Pick<TraceStatement, "uid" | "ordinal" | "text"> {
  const uid = names.get(segment.ordinal);

  enforceTrue(uid, Error, `no name for statement ${segment.ordinal}`);

  return {
    uid,
    ordinal: segment.ordinal,
    text: segment.text.trim(),
  };
}

function statementLinks(
  input: MirroredDocument,
  text: string,
  tests: AnchoredTests | undefined,
): TraceStatement["links"] {
  return [
    ...testLinksOf(input.path, text, tests),
    ...codeLinksOf(input.path, text, input.definitions),
    ...adrLinksOf(text, input.adrPaths),
  ];
}

/** An acceptance criterion carries its test and code links only, and no kind or testability of its own: the graph keeps it apart from the statements. */
function criterionOf(derivation: Derivation, segment: Segment): TraceStatement {
  const { input } = derivation;
  const links = [
    ...testLinksOf(input.path, segment.text, undefined),
    ...codeLinksOf(input.path, segment.text, input.definitions),
  ];

  const fields = segmentFields(derivation, segment);

  return {
    ...fields,
    uid: `${fields.uid}-ac`,
    kind: "acceptance-criterion",
    state: stateOf(undefined, links),
    links,
  };
}

function documentOf(
  path: string,
  title: string | null,
  sections: TraceSection[],
  statements: TraceStatement[],
): TraceDocument {
  return {
    filePath: path,
    title: title?.trim() || cardTitle(path, sections),
    description: statements.at(0)?.text ?? "",
    sections,
    statements,
    coverage: coverageOf(statements),
  };
}

/** The first section's heading, else the file's name, for a document with no `# ` title. */
function cardTitle(path: string, sections: TraceSection[]): string {
  return sections.at(0)?.heading ?? basename(path);
}
