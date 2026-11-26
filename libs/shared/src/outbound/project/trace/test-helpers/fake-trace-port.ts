/** An in-memory trace port for the reads the pre-merge impact check makes: the coupled statements, capped at the limit asked as the stores cap them, the tests covering a file, and a spec's source. Every other read refuses, so a test notices when the check starts asking for more. */

import { intervalsOverlap } from "../../../../domain/spec-trace/line-range.js";
import type {
  CoverageTarget,
  CoveringTest,
  GraphContextBlock,
  TracePort,
} from "../trace-port.js";
import {
  DEFAULT_LIMIT,
  type GraphContextStatement,
} from "../../../spec-trace/graph-context.js";

/** A statement the store links to a test or to code; its id defaults to its spec and its place in the list. */
export interface FakeStatement {
  xid?: string;
  specPath: string;
  specTitle: string;
  section?: string;
  text: string;
  testFiles?: string[];
}

/** One test file's run of a source file on the default branch. */
export interface FakeCoverage {
  file: string;
  testFile: string;
  ranges: [number, number][];
}

export interface FakeTraceStore {
  statements?: FakeStatement[];
  coverage?: FakeCoverage[];
  /** Spec markdown as the default branch holds it, by path. */
  sources?: Record<string, string>;
}

export type RecordingTracePort = TracePort & { asked: string[] };

const refuse = async (): Promise<never> => {
  throw new Error("the impact check does not read this");
};

export function fakeTracePort(store: FakeTraceStore): RecordingTracePort {
  const asked: string[] = [];

  return {
    asked,
    ...refusedReads(),
    graphContext: async (_repo, opts) => {
      asked.push("graphContext");

      return contextBlock(store.statements ?? [], opts?.limit);
    },
    testsCovering: async (_repo, target) => {
      asked.push(`testsCovering ${target.file}`);

      return coveringTests(store.coverage ?? [], target);
    },
    source: async (_repo, filePath) => {
      asked.push(`source ${filePath}`);

      return store.sources?.[filePath] ?? null;
    },
  };
}

function refusedReads() {
  return {
    listSpecs: refuse,
    specSummaries: refuse,
    listAdrs: refuse,
    adrSummaries: refuse,
    document: refuse,
    graph: refuse,
    ring: refuse,
    allSpecs: refuse,
    allAdrs: refuse,
    statementsAt: refuse,
    callers: refuse,
    coverageBaseline: refuse,
  };
}

function contextBlock(
  statements: FakeStatement[],
  limit = DEFAULT_LIMIT,
): GraphContextBlock {
  return {
    statements: statements.slice(0, limit).map(contextStatement),
    adrRefs: [],
    testSelectors: [],
    truncated: statements.length > limit,
  };
}

function contextStatement(
  stmt: FakeStatement,
  index: number,
): GraphContextStatement {
  return {
    xid: stmt.xid ?? `${stmt.specPath}#s${index}`,
    specPath: stmt.specPath,
    specTitle: stmt.specTitle,
    section: stmt.section,
    statementText: stmt.text,
    signal: "normal",
    adrs: [],
    testSelectors: stmt.testFiles ?? [],
  };
}

function coveringTests(
  coverage: FakeCoverage[],
  target: CoverageTarget,
): CoveringTest[] {
  const asked = target.ranges ?? [];

  return coverage
    .filter((run) => run.file === target.file)
    .filter((run) =>
      run.ranges.some(([cs, ce]) =>
        asked.some(([s, e]) => intervalsOverlap(cs, ce, s, e)),
      ),
    )
    .map((run) => ({ testFile: run.testFile, ranges: run.ranges }));
}
