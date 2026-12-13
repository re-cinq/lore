// Coverage read from the source's `covers` edges at the `file-lines` node level: which test files ran a span or a target, and, by the reference each edge's test end carries, which tests of each file did. A test's statements are those of the outcome edges whose test end carries the same reference, so a file's coverage is attributed test by test; an edge without a reference, as a report that measures coverage per test file writes it, keeps the file's grain, every test of its file.

import type { TraceStatement } from "../../../domain/spec-trace/assemble-trace-document.js";
import { mergeRanges } from "../../../domain/spec-trace/line-range.js";
import { isDocSetKey } from "../../../domain/utopia/docs/doc-edges.js";
import type { EdgeLines } from "../../../domain/utopia/edges/edge-sets.js";
import type { ReadEdge } from "../../utopia/utopia-edge-reads.js";
import type {
  LinkedStatement,
  LineSpan,
} from "../../spec-trace/statements-at.js";
import type { CoverageTarget, CoveringTest } from "./trace-port.js";
import {
  coveringTestsOf,
  isCoveringRef,
  type CoveringFile,
  type CoveringTests,
} from "./trace-utopia-covering-tests.js";
import {
  edgesMeeting,
  isOutcome,
  nameOf,
  pathOf,
  same,
  statementsOf,
  statementsOfEdge,
  type EdgeTraceReads,
} from "./trace-utopia-edge-reads.js";

/** The test files whose covered ranges meet the span, each with the tests of it whose own edges do. */
export async function edgeCoveringFilesAt(
  reads: EdgeTraceReads,
  span: LineSpan,
): Promise<CoveringFile[]> {
  const edges = await edgesMeeting(reads, span, isCovers);

  return [...groupedBy(edges, subjectName)].map(([name, runs]) => ({
    testFile: pathOf(reads, name),
    tests: testsOf(runs),
  }));
}

/** The statements the covering tests' outcome edges link, reached by covering the span. */
export async function edgeStatementsOfTestFiles(
  reads: EdgeTraceReads,
  files: readonly CoveringFile[],
): Promise<LinkedStatement[]> {
  const edges = await Promise.all(
    files.map(({ testFile, tests }) => outcomesOf(reads, testFile, tests)),
  );

  return statementsOf(reads, edges.flat(), "covered");
}

/** The first statement one of the tests meant of a test file is linked to, by the file's path. */
export type FirstStatement = (
  testFile: string,
  tests: CoveringTests,
) => Promise<TraceStatement | null>;

/** The test files whose runs covered the target, each with every range of the file it ran and the first statement a test of it that ran the file is linked to: from the test report's outcome edges unless `statementOf` reads it elsewhere. */
export async function edgeTestsCovering(
  reads: EdgeTraceReads,
  target: CoverageTarget,
  statementOf: FirstStatement = (testFile, tests) =>
    firstStatement(reads, testFile, tests),
): Promise<CoveringTest[]> {
  const file = nameOf(reads, target.file);
  const covers = (await reads.edgesOf(file)).filter(
    (edge) => isCovers(edge) && same(edge.object.name, file),
  );
  const hit = [...groupedBy(covers, subjectName)].filter(([, runs]) =>
    runs.some((edge) => withinTarget(edge.object_lines, target)),
  );

  return Promise.all(
    hit.map(([testFile, runs]) =>
      coveringTest(pathOf(reads, testFile), runs, statementOf),
    ),
  );
}

async function coveringTest(
  testFile: string,
  runs: readonly ReadEdge[],
  statementOf: FirstStatement,
): Promise<CoveringTest> {
  const statement = await statementOf(testFile, testsOf(runs));
  const ranges = runs.flatMap((edge) =>
    edge.object_lines ? [[...edge.object_lines] as [number, number]] : [],
  );

  return {
    testFile,
    ...(statement ? { statement: statement.text } : {}),
    ranges: mergeRanges(ranges),
  };
}

function testsOf(runs: readonly ReadEdge[]): CoveringTests {
  return coveringTestsOf(runs.map((edge) => edge.subject_ref));
}

function subjectName(edge: ReadEdge): string {
  return edge.subject.name;
}

/** The outcome edges into the test file whose test end is one of the tests meant. */
async function outcomesOf(
  reads: EdgeTraceReads,
  testFile: string,
  tests: CoveringTests,
): Promise<ReadEdge[]> {
  const name = nameOf(reads, testFile);

  return (await reads.edgesOf(name)).filter(
    (edge) =>
      isOutcome(edge) &&
      same(edge.object.name, name) &&
      isCoveringRef(tests, edge.object_ref),
  );
}

/** The first statement an outcome edge of the test report links to one of the tests meant, the tests in the order they stand in their file. A link a document wrote into the test file (its `doc:` set) is passed over: the item read names only a statement a test of the file declares. */
async function firstStatement(
  reads: EdgeTraceReads,
  testFile: string,
  tests: CoveringTests,
): Promise<TraceStatement | null> {
  const reported = (await outcomesOf(reads, testFile, tests))
    .filter((edge) => !isDocSetKey(edge.set))
    .sort((a, b) => testLine(a) - testLine(b));

  for (const edge of reported) {
    const statement = (await statementsOfEdge(reads, edge)).at(0);

    if (statement !== undefined) {
      return statement;
    }
  }

  return null;
}

function testLine(edge: ReadEdge): number {
  return edge.object_lines?.[0] ?? Number.MAX_SAFE_INTEGER;
}

function isCovers(edge: ReadEdge): boolean {
  return edge.predicate === "covers";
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
