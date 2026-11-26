/** The code side of the pre-merge impact read, through the trace port whichever store answers it: a changed file couples to the statements whose implementation link names it, to the statements a test link into it validates, and, line-precise, to the statements validated by a test whose run covered a changed line. */

import type { TracePort } from "../../outbound/project/trace/trace-port.js";
import type { GraphContextStatement } from "../../outbound/spec-trace/graph-context.js";
import {
  linkedCodeFiles,
  linkedTests,
  type Evidence,
  type ImpactStatement,
} from "./impact-statement.js";
import type { ChangedRange } from "./impact-types.js";

/** The coupling read caps its answer for context assembly; the check needs every coupled statement of the repo. */
const EVERY_STATEMENT = Number.MAX_SAFE_INTEGER;

export type KeyedStatement = ImpactStatement & { xid: string };

/** A coupled statement with the files its links name. */
export interface CoupledStatement {
  key: string;
  /** Its place in its spec, when the store gives it apart from the key. */
  ordinal?: number;
  specPath: string;
  specTitle: string;
  section?: string;
  text: string;
  codeFiles: Set<string>;
  testFiles: Set<string>;
  tests: ImpactStatement["tests"];
}

/** What one changed file is read against: the port, the repo, and every statement coupled to code or tests. */
export interface CouplingContext {
  trace: TracePort;
  repo: string;
  statements: CoupledStatement[];
}

/** Every statement of the repo linked to a test or to code, read once per report. */
export async function coupledStatements(
  trace: TracePort,
  repo: string,
): Promise<CoupledStatement[]> {
  const block = await trace.graphContext(repo, { limit: EVERY_STATEMENT });

  return block.statements.map(coupledStatementOf);
}

/** Keyed by the store's own statement id, so two statements of identical text stay two findings. The test files come from the store's validated-by links, which also hold tests anchored from the test side; the implementation files from the statement's links, since the coupling read names no code. */
function coupledStatementOf(stmt: GraphContextStatement): CoupledStatement {
  return {
    key: stmt.xid,
    ...(stmt.ordinal === undefined ? {} : { ordinal: stmt.ordinal }),
    specPath: stmt.specPath,
    specTitle: stmt.specTitle,
    section: stmt.section,
    text: stmt.statementText,
    codeFiles: new Set(linkedCodeFiles(stmt.specPath, stmt.statementText)),
    testFiles: new Set(stmt.testSelectors),
    tests: withStoredTests(
      linkedTests(stmt.specPath, stmt.statementText),
      stmt.testSelectors,
    ),
  };
}

/** The tests a statement's links name, then each test file the store links it to that they do not name, with no title or line to show. */
export function withStoredTests(
  tests: ImpactStatement["tests"],
  testFiles: Iterable<string>,
): ImpactStatement["tests"] {
  const named = new Set(tests.map((test) => test.file));
  const unnamed = [...new Set(testFiles)].filter((file) => !named.has(file));

  return [...tests, ...unnamed.map((file) => ({ file, name: "", line: 0 }))];
}

/** The statements one changed file couples to. A link couples its whole file, since a `#L` anchor is a navigation aid and not a maintained interval; coverage is line-precise and so read only for an aligned file. */
export async function fileCoupling(
  context: CouplingContext,
  file: ChangedRange,
  { aligned }: { aligned: boolean },
): Promise<KeyedStatement[]> {
  const { statements } = context;
  const linked = [
    ...findings(statements, (s) => s.codeFiles.has(file.path), {
      file,
      evidence: "file-link",
    }),
    ...findings(statements, (s) => s.testFiles.has(file.path), {
      file,
      evidence: "test-link",
    }),
  ];

  return aligned
    ? [...linked, ...(await coveredFindings(context, file))]
    : linked;
}

/** The statements validated by a test file whose run on the default branch covered one of the changed lines. The store keeps coverage per test file, so a covering file that validates other statements too cannot say whose test ran the lines: such a match is only `file-coverage`. */
async function coveredFindings(
  { trace, repo, statements }: CouplingContext,
  file: ChangedRange,
): Promise<KeyedStatement[]> {
  const ranges = file.baseRanges ?? file.ranges;

  if (ranges.length === 0) {
    return [];
  }
  const covering = await trace.testsCovering(repo, { file: file.path, ranges });
  const { covered, precise } = coverageOf(statements, covering);

  return [
    ...findings(statements, precise, { file, evidence: "coverage" }),
    ...findings(statements, (s) => covered(s) && !precise(s), {
      file,
      evidence: "file-coverage",
    }),
  ];
}

/** Whether a statement lists a covering test file, and whether one of those files validates no other statement of the repo. */
function coverageOf(
  statements: CoupledStatement[],
  covering: { testFile: string }[],
) {
  const testFiles = new Set(covering.map((test) => test.testFile));
  const validators = validatorCounts(statements);
  const listing = (stmt: CoupledStatement) =>
    [...stmt.testFiles].filter((testFile) => testFiles.has(testFile));

  return {
    covered: (stmt: CoupledStatement) => listing(stmt).length > 0,
    precise: (stmt: CoupledStatement) =>
      listing(stmt).some((testFile) => validators.get(testFile) === 1),
  };
}

/** How many of the repo's statements each test file validates. */
function validatorCounts(statements: CoupledStatement[]): Map<string, number> {
  const counts = new Map<string, number>();

  for (const testFile of statements.flatMap((stmt) => [...stmt.testFiles])) {
    counts.set(testFile, (counts.get(testFile) ?? 0) + 1);
  }

  return counts;
}

function findings(
  statements: CoupledStatement[],
  couples: (stmt: CoupledStatement) => boolean,
  { file, evidence }: { file: ChangedRange; evidence: Evidence },
): KeyedStatement[] {
  return statements
    .filter(couples)
    .map((stmt) => findingOf(stmt, file.path, evidence));
}

function findingOf(
  stmt: CoupledStatement,
  changedFile: string,
  evidence: Evidence,
): KeyedStatement {
  return {
    xid: stmt.key,
    specPath: stmt.specPath,
    specTitle: stmt.specTitle,
    section: stmt.section,
    statementText: stmt.text,
    statementAnchor: stmt.specPath,
    tests: stmt.tests,
    changedFile,
    evidence,
  };
}
