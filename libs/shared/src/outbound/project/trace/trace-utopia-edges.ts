// The trace reads that start from code, answered from the source's edges read by name (re-cinq/utopia RC-055) once the links are edges at the `file-lines` node level: from a source file to the statements that reach a span of it, and to the test files whose runs covered it, with the ranges on the edges. Two reads answer a file: its own edges, then the edges of each test file that covered the span. No `.lines` item, no `code:` item and no coverage index is read.

import type { TraceStatement } from "../../../domain/spec-trace/assemble-trace-document.js";
import { mergeRanges } from "../../../domain/spec-trace/line-range.js";
import type { EdgeLines } from "../../../domain/utopia/edges/edge-sets.js";
import type { ReadEdge } from "../../utopia/utopia-edge-reads.js";
import type {
  LinkedStatement,
  LineSpan,
  StatementReach,
} from "../../spec-trace/statements-at.js";
import type { CoverageTarget, CoveringTest } from "./trace-port.js";
import { firstOfEachText } from "./trace-utopia-code.js";

export interface EdgeTraceReads {
  repo: string;
  /** The source's edges touching the named file, each name read once per call. */
  edgesOf(name: string): Promise<ReadEdge[]>;
  /** The statements of a document whose own lines meet `lines`, in ordinal order. */
  statementsAt(path: string, lines: EdgeLines): Promise<TraceStatement[]>;
}

const OUTCOMES = new Set(["validated_by", "violated_by"]);

/** The statements that reach `span`, each once, in the order validated, implemented, covered, as the graph reads order them. */
export async function edgeStatementsAt(
  reads: EdgeTraceReads,
  span: LineSpan,
): Promise<LinkedStatement[]> {
  const file = nameOf(reads, span.file);
  const edges = (await reads.edgesOf(file)).filter(
    (edge) => same(edge.object.name, file) && meets(edge.object_lines, span),
  );
  const covering = new Set(edges.filter(isCovers).map(subjectName));
  const implemented = edges.filter(
    (edge) => edge.predicate === "implemented_by",
  );
  const viaTests = await outcomesOfTestFiles(reads, [...covering]);

  return firstOfEachText([
    ...(await statementsOf(reads, edges.filter(isOutcome), "validated")),
    ...(await statementsOf(reads, implemented, "implemented")),
    ...(await statementsOf(reads, viaTests, "covered")),
  ]);
}

/** The test files whose runs covered the target, each with every range of the file it ran and the first statement one of its tests is linked to. */
export async function edgeTestsCovering(
  reads: EdgeTraceReads,
  target: CoverageTarget,
): Promise<CoveringTest[]> {
  const file = nameOf(reads, target.file);
  const covers = (await reads.edgesOf(file)).filter(
    (edge) => isCovers(edge) && same(edge.object.name, file),
  );
  const hit = [...groupedBy(covers, subjectName)].filter(([, runs]) =>
    runs.some((edge) => withinTarget(edge.object_lines, target)),
  );

  return Promise.all(
    hit.map(([testFile, runs]) => coveringTest(reads, testFile, runs)),
  );
}

async function coveringTest(
  reads: EdgeTraceReads,
  testFile: string,
  runs: readonly ReadEdge[],
): Promise<CoveringTest> {
  const statement = await firstStatement(reads, testFile);
  const ranges = runs.flatMap((edge) =>
    edge.object_lines ? [[...edge.object_lines] as [number, number]] : [],
  );

  return {
    testFile: pathOf(reads, testFile),
    ...(statement ? { statement: statement.text } : {}),
    ranges: mergeRanges(ranges),
  };
}

function subjectName(edge: ReadEdge): string {
  return edge.subject.name;
}

async function outcomesOfTestFiles(
  reads: EdgeTraceReads,
  testFiles: readonly string[],
): Promise<ReadEdge[]> {
  const edges = await Promise.all(
    testFiles.map(async (testFile) =>
      (await reads.edgesOf(testFile)).filter(
        (edge) => isOutcome(edge) && same(edge.object.name, testFile),
      ),
    ),
  );

  return edges.flat();
}

async function firstStatement(
  reads: EdgeTraceReads,
  testFile: string,
): Promise<TraceStatement | null> {
  for (const edge of await outcomesOfTestFiles(reads, [testFile])) {
    const statement = (await statementsOfEdge(reads, edge)).at(0);

    if (statement !== undefined) {
      return statement;
    }
  }

  return null;
}

async function statementsOf(
  reads: EdgeTraceReads,
  edges: readonly ReadEdge[],
  via: StatementReach,
): Promise<LinkedStatement[]> {
  const statements = await Promise.all(
    edges.map((edge) => statementsOfEdge(reads, edge)),
  );

  return statements.flat().map((statement) => ({ text: statement.text, via }));
}

/** The statements the edge's subject lines name in its document; none for an edge without them. */
function statementsOfEdge(
  reads: EdgeTraceReads,
  edge: ReadEdge,
): Promise<TraceStatement[]> {
  return edge.subject_lines
    ? reads.statementsAt(pathOf(reads, edge.subject.name), edge.subject_lines)
    : Promise.resolve([]);
}

function isCovers(edge: ReadEdge): boolean {
  return edge.predicate === "covers";
}

function isOutcome(edge: ReadEdge): boolean {
  return OUTCOMES.has(edge.predicate);
}

/** An end with no lines relates the whole file, so it meets no span: a statement reaches a span through the lines it cites. */
function meets(lines: EdgeLines | null, span: LineSpan): boolean {
  return (
    lines !== null && lines[0] <= span.endLine && span.startLine <= lines[1]
  );
}

function withinTarget(
  lines: EdgeLines | null,
  target: CoverageTarget,
): boolean {
  return (
    lines !== null &&
    (!target.ranges?.length ||
      target.ranges.some(
        ([start, end]) => lines[0] <= end && start <= lines[1],
      ))
  );
}

function groupedBy<T>(
  values: readonly T[],
  keyOf: (value: T) => string,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();

  values.forEach((value) => {
    const group = groups.get(keyOf(value)) ?? [];

    group.push(value);
    groups.set(keyOf(value), group);
  });

  return groups;
}

/** Utopia matches names without case, as a repository's owner may be written either way. */
function same(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

function nameOf(reads: EdgeTraceReads, path: string): string {
  return `${reads.repo}:${path}`;
}

function pathOf(reads: EdgeTraceReads, name: string): string {
  return name.slice(reads.repo.length + 1);
}
