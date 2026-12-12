// A test file's coverage as one edge set per covered file (`test:<test file>><covered file>`), each written in one request, at the node level edges/edge-assumptions.ts decides. At `file-lines` the test file `covers` the covered file once per merged range, the range on the edge: coverage is measured per test file, so a test node would repeat its file's ranges. At `definitions` each test `covers` the definitions its ranges fall in, or the file for lines outside every definition, and the file `defines` them.

import type { CoveredChunk } from "../../test-report.js";
import type { Fragment, KeyedPart } from "../fragments.js";
import { edgeOf, type EdgeNodes } from "../edges/edge-assumptions.js";
import { edgeSetOf, type EdgeSet } from "../edges/edge-sets.js";
import { edgeSetKey, edgesOfFragments } from "./coverage-edges.js";
import { rangesByFile } from "./test-lines.js";

/** One test's cover parts, each keyed by the covered file first: what the definition level builds its sets from. */
export interface TestCovers {
  test: string;
  parts: KeyedPart<Fragment>[];
}

/** What one test file's tests ran, for its coverage sets. */
export interface FileCoverage {
  repo: string;
  testPath: string;
  /** Every range any of the file's tests ran. */
  covered: CoveredChunk[];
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

/** The covered file of a coverage set's key. */
export function coveredPathOf(key: string): string {
  return key.slice(key.indexOf(">") + 1);
}

function fileLineSets(
  { repo, testPath, covered }: FileCoverage,
  nodes: EdgeNodes,
): EdgeSet[] {
  const testFile = nodes.code({ repo, path: testPath });

  return [...rangesByFile(covered)].map(([path, ranges]) =>
    edgeSetOf(
      edgeSetKey(testPath, path),
      ranges.map(({ start, end }) =>
        edgeOf(
          testFile,
          "covers",
          nodes.code({ repo, path, lines: [start, end] }),
        ),
      ),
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

/** The covered file of a kept set's key, or none for the file's outcome set. */
export function coveragePathOfKept(key: string, outcomeKey: string): string[] {
  return key === outcomeKey ? [] : [coveredPathOf(key)];
}
