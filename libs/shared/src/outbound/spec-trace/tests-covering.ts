/** `tests_covering(file, range)` (issue #1770): which tests exercise a span, so a round that goes red can tell the test it just wrote from a regression it just caused. */

import type { DgraphClientPort } from "./deps.js";
import { withTxn } from "./dgraph-upsert.js";
import {
  parseRanges,
  intervalsOverlap,
} from "../../domain/spec-trace/line-range.js";
import { mainScope, scopedXid } from "../../domain/spec-trace/trace-scope.js";

/** One test file whose run on the default branch exercises the asked-about span. Coverage is aggregated per test FILE at ingest, so this names a file rather than one `it()`. */
export interface CoveringTest {
  testFile: string;
  /** The spec statement the file's tests validate, when one is declared. */
  statement?: string;
  /** The 1-based inclusive line ranges of the asked-about file the test file's tests ran. */
  ranges: [number, number][];
}

/** What the caller wants covered: one file, optionally narrowed to line ranges. */
export interface CoverageTarget {
  file: string;
  ranges?: [number, number][];
}

interface GraphTestChunk {
  "TestChunk.file_path"?: string;
  stmts?: { "Statement.text"?: string }[];
}

interface GraphCoverage {
  file?: { "file|ranges"?: string }[];
  tc?: GraphTestChunk[];
}

// Starts from the asked-about file's node, keyed by repo and path as the coverage ingest writes it, and walks back to the coverage records of the repo that cover it. Rooted at every coverage record of the repo instead, each answer carried all of the repo's test files and their statements, gigabytes once a whole run's coverage is in.
const COVERING_QUERY = `query q($repo: string, $fx: string) {
  var(func: eq(File.xid, $fx)) {
    covering as ~Coverage.covers @filter(eq(Coverage.repo, $repo))
  }
  covs(func: uid(covering)) {
    file: Coverage.covers @facets(ranges) @filter(eq(File.xid, $fx)) { File.path }
    tc: ~TestChunk.coverage {
      TestChunk.file_path
      stmts: ~Statement.validated_by { Statement.text }
    }
  }
}`;

/** The tests covering `target` on the repo's default branch, the only coverage the graph keeps. */
export async function testsCovering(
  dgraph: DgraphClientPort,
  repo: string,
  target: CoverageTarget,
): Promise<CoveringTest[]> {
  const covs = await withTxn(dgraph, async (txn) => {
    const res = await txn.queryWithVars(COVERING_QUERY, {
      $repo: repo,
      $fx: scopedXid(mainScope(repo), target.file),
    });

    return (res.data.covs ?? []) as GraphCoverage[];
  });

  return dedupe(
    covs
      .filter((cov) => coversTarget(cov, target))
      .flatMap((cov) => coveringTestsOf(cov)),
  );
}

/** The test files of one coverage record, each carrying the record's ranges of the file. */
function coveringTestsOf(cov: GraphCoverage): CoveringTest[] {
  const ranges = coveredRanges(cov);

  return (cov.tc ?? []).map((tc) => toCoveringTest(tc, ranges));
}

/** Whether this record touches the file at all, and within the asked-about ranges when the caller narrowed them. */
function coversTarget(cov: GraphCoverage, target: CoverageTarget): boolean {
  const covered = coveredRanges(cov);

  if (covered.length === 0) {
    return false;
  }

  if (!target.ranges?.length) {
    return true;
  }

  return covered.some(([cs, ce]) =>
    target.ranges!.some(([s, e]) => intervalsOverlap(cs, ce, s, e)),
  );
}

/** The intervals this coverage record claims in the asked-about file. */
function coveredRanges(cov: GraphCoverage): [number, number][] {
  const files = cov.file ?? [];

  return files.length ? parseRanges(files[0]["file|ranges"] ?? "") : [];
}

function toCoveringTest(
  chunk: GraphTestChunk,
  ranges: [number, number][],
): CoveringTest {
  const statement = firstStatementText(chunk.stmts);

  return {
    testFile: chunk["TestChunk.file_path"] ?? "",
    ...(statement ? { statement } : {}),
    ranges,
  };
}

/** One entry per test file — several coverage records can name the same one — carrying the ranges of all of them. */
function dedupe(tests: CoveringTest[]): CoveringTest[] {
  const byFile = new Map<string, CoveringTest>();

  for (const test of tests) {
    const seen = byFile.get(test.testFile);

    byFile.set(
      test.testFile,
      seen ? { ...seen, ranges: [...seen.ranges, ...test.ranges] } : test,
    );
  }

  return [...byFile.values()];
}

/** The statement text of the first validating edge, or undefined when the chunk validates none. */
function firstStatementText(
  stmts: { "Statement.text"?: string }[] | undefined,
): string | undefined {
  const first = stmts?.at(0);

  return first?.["Statement.text"];
}
