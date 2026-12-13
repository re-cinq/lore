// A test file's coverage as one edge set per covered file (`test:<test file>><covered file>`), each written in one request, at the node level edges/edge-assumptions.ts decides. At `file-lines` the test file `covers` the covered file once per merged range, the range on the covered end. A report that measured coverage per test file gives every test of the file the same ranges, and its edges name no test. Only where the tests of a file differ in the ranges they ran of a covered file is each range written once per test, the test's own lines and its name as the reference on the test file's end, so a read tells which test of the file ran a line. At `definitions` each test `covers` the definitions its ranges fall in, or the file for lines outside every definition, and the file `defines` them.

import type { CoveredChunk } from "../../test-report.js";
import type { Fragment, KeyedPart } from "../fragments.js";
import {
  edgeOf,
  type EdgeNodes,
  type Placed,
  type TestPlace,
} from "../edges/edge-assumptions.js";
import {
  edgeSetOf,
  type Edge,
  type EdgeLines,
  type EdgeSet,
} from "../edges/edge-sets.js";
import { edgeSetKey, edgesOfFragments } from "./coverage-edges.js";
import { rangesByFile, type LineRange } from "./test-lines.js";

/** One test's cover parts, each keyed by the covered file first: what the definition level builds its sets from. */
export interface TestCovers {
  test: string;
  parts: KeyedPart<Fragment>[];
}

/** One test of a file that ran, where it stands, and every range its runs covered. */
export interface TestRun {
  test: TestPlace;
  covered: CoveredChunk[];
}

/** What one test file's tests ran, for its coverage sets. */
export interface FileCoverage {
  repo: string;
  testPath: string;
  /** Each test that has a result with the ranges it ran; read at the file-lines level only. */
  runs: TestRun[];
  /** Each test's cover parts; read at the definition level only. */
  tests(): TestCovers[];
}

export function coverageSets(
  coverage: FileCoverage,
  nodes: EdgeNodes,
): EdgeSet[] {
  return nodes.level === "file-lines"
    ? fileLineSets(coverage, nodes)
    : definitionSets(coverage);
}

function fileLineSets(coverage: FileCoverage, nodes: EdgeNodes): EdgeSet[] {
  const { repo, testPath, runs } = coverage;
  const whole = nodes.code({ repo, path: testPath });

  return [...ranByCoveredFile(runs)].map(([path, ran]) => {
    const object = (lines: EdgeLines) => nodes.code({ repo, path, lines });
    const subjects = sharedByAll(ran, runs.length)
      ? [{ subject: whole, ranges: ran[0].ranges }]
      : ran.map(({ test, ranges }) => ({ subject: nodes.test(test), ranges }));

    return edgeSetOf(edgeSetKey(testPath, path), coversEdges(subjects, object));
  });
}

/** Each covered file's tests with the merged ranges each ran of it, in path order. */
function ranByCoveredFile(runs: readonly TestRun[]): Map<string, RanRanges[]> {
  const byPath = new Map<string, RanRanges[]>();

  runs.forEach(({ test, covered }) =>
    rangesByFile(covered).forEach((ranges, path) => {
      const ran = byPath.get(path) ?? [];

      ran.push({ test, ranges });
      byPath.set(path, ran);
    }),
  );

  return new Map([...byPath].sort(([a], [b]) => a.localeCompare(b)));
}

/** One test's merged ranges of one covered file. */
interface RanRanges {
  test: TestPlace;
  ranges: LineRange[];
}

/** Whether every test of the file that ran covered the same ranges of the covered file: a report that measured coverage per test file gives each of its tests the file's ranges, and names no test that ran a line. */
function sharedByAll(ran: readonly RanRanges[], tests: number): boolean {
  const [first] = ran.map(({ ranges }) => JSON.stringify(ranges));

  return (
    ran.length === tests &&
    ran.every(({ ranges }) => JSON.stringify(ranges) === first)
  );
}

function coversEdges(
  subjects: ReadonlyArray<{ subject: Placed; ranges: LineRange[] }>,
  object: (lines: EdgeLines) => Placed,
): Edge[] {
  return subjects.flatMap(({ subject, ranges }) =>
    ranges.map(({ start, end }) =>
      edgeOf(subject, "covers", object([start, end])),
    ),
  );
}

function definitionSets(coverage: FileCoverage): EdgeSet[] {
  return [...fragmentsByCoveredFile(coverage.tests())].map(
    ([path, fragments]) =>
      edgeSetOf(
        edgeSetKey(coverage.testPath, path),
        edgesOfFragments(fragments),
      ),
  );
}

/** Each covered file's parts across the tests, each with its test, which the parts name but do not list, in path order. */
function fragmentsByCoveredFile(
  covers: readonly TestCovers[],
): Map<string, Fragment[]> {
  const byPath = new Map<string, Fragment[]>();

  covers.forEach(({ test, parts }) =>
    parts.forEach(({ keys: [path], part }) => {
      const fragments = byPath.get(path) ?? [];

      fragments.push({ e: [[test, "Test", true]], s: [] }, part);
      byPath.set(path, fragments);
    }),
  );

  return new Map([...byPath].sort(([a], [b]) => a.localeCompare(b)));
}
