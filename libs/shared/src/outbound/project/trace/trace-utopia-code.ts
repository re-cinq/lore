// The trace reads that start from code, answered from the Utopia mirror: which statements reach a span of a file and which tests cover it (the call graph is in trace-utopia-callers.ts). The entities' facts say who may point at what; an entity's detail also keeps the facts of earlier versions, so each edge is confirmed against what Lore last pushed: the lines and calls from the `code:` and `.lines` items, a statement's links from its spec's derived document. Utopia filters no number: every overlap with a span is computed here.

import type { TraceStatement } from "../../../domain/spec-trace/assemble-trace-document.js";
import { mergeRanges } from "../../../domain/spec-trace/line-range.js";
import {
  absoluteRanges,
  type LineRange,
} from "../../../domain/utopia/test-coverage/test-lines.js";
import type { CodeSpan } from "../../../domain/code-span.js";
import type {
  LinkedStatement,
  LineSpan,
  StatementReach,
} from "../../spec-trace/statements-at.js";
import type { CoverageTarget, CoveringTest } from "./trace-port.js";
import {
  isCoveringTest,
  type CoveringTests,
} from "./trace-utopia-covering-tests.js";
import { distinct, type Neighbour } from "./utopia-code-neighbours.js";
import type { UtopiaCodeGraph } from "./utopia-code-graph.js";

/** A spec statement by the name its `stmt:` item gives it, as its document derives it; null for an acceptance criterion or a statement the document no longer has. */
export type StatementLookup = (name: string) => Promise<TraceStatement | null>;

export interface CodeReads {
  graph: UtopiaCodeGraph;
  statement: StatementLookup;
}

/** A test whose `.lines` item names lines of the asked-about file: all of them, and whether one falls within what was asked. */
interface CoveringRun {
  test: Neighbour;
  testFile: string;
  ranges: LineRange[];
  hits: boolean;
}

/** The statements that reach `span`, each once, in the order validated, implemented, covered, as the Dgraph read orders them. */
export async function utopiaStatementsAt(
  reads: CodeReads,
  span: LineSpan,
): Promise<LinkedStatement[]> {
  return firstOfEachText([
    ...(await itemValidatedAt(reads, span)),
    ...(await itemImplementedAt(reads, span)),
    ...(await itemCoveredAt(reads, span)),
  ]);
}

/** One part of what reaches a span, read from the statement items. */
export type ItemPart = (
  reads: CodeReads,
  span: LineSpan,
) => Promise<LinkedStatement[]>;

/** The statements a test declared in the span validates or violates. */
export const itemValidatedAt: ItemPart = onFile(validatedAt);

/** The statements whose code link cites a line in the span. */
export const itemImplementedAt: ItemPart = onFile(implementedAt);

/** The statements validated or violated by a test whose run covered a line of the span. */
export const itemCoveredAt: ItemPart = onFile(coveredAt);

/** The first statement one of the test file's tests declares that resolves to a statement: any test of the file, or only the tests meant. */
export function itemFirstStatement(
  reads: CodeReads,
  testFile: string,
  tests: CoveringTests = null,
): Promise<TraceStatement | null> {
  return firstResolved(reads, reads.graph.testStatements(testFile), (test) =>
    isCoveringTest(tests, test),
  );
}

/** The part on the span's file entity; none for a file the mirror does not hold. */
function onFile(
  part: (
    reads: CodeReads,
    file: Neighbour,
    span: LineSpan,
  ) => Promise<LinkedStatement[]>,
): ItemPart {
  return async (reads, span) => {
    const file = await fileEntity(reads.graph, span.file);

    return file ? part(reads, file, span) : [];
  };
}

/** Each statement once, at its first reach. */
export function firstOfEachText(found: LinkedStatement[]): LinkedStatement[] {
  const seen = new Set<string>();

  return found.filter((statement) => {
    const fresh = !seen.has(statement.text);

    seen.add(statement.text);

    return fresh;
  });
}

/** The test files one of whose tests ran the target, one entry each with every range of the file all of its tests ran, as Dgraph's per-file coverage record answers, and the statement one of them declares. */
export async function utopiaTestsCovering(
  reads: CodeReads,
  target: CoverageTarget,
): Promise<CoveringTest[]> {
  const file = await fileEntity(reads.graph, target.file);
  const runs = file ? await coveringRuns(reads.graph, file, target) : [];
  const files = [
    ...new Set(runs.filter((run) => run.hits).map((run) => run.testFile)),
  ];

  return Promise.all(
    files.map((testFile) => coveringFile(reads, testFile, runs)),
  );
}

export async function fileEntity(
  graph: UtopiaCodeGraph,
  path: string,
): Promise<Neighbour | null> {
  const files = await graph.entities(`${graph.repo}:${path}`, "SourceFile");

  return files.find((file) => graph.pathOf(file.name) === path) ?? null;
}

/** A test declared in the span, and the statements it validates. */
async function validatedAt(
  reads: CodeReads,
  file: Neighbour,
  span: LineSpan,
): Promise<LinkedStatement[]> {
  const standing = new Set(
    (await reads.graph.testLines(span.file))
      .filter(
        ({ start, end }) =>
          start !== null && overlaps(start, end ?? start, span),
      )
      .map(({ test }) => test.toLowerCase()),
  );
  const tests = (
    await reads.graph.neighbours(file.id, "contains", "out")
  ).filter((test) => standing.has(test.name.toLowerCase()));

  return statementsValidating(reads, tests, "validated");
}

/** A statement implemented by the file or one of its definitions whose code link into the file cites a line in the span. */
async function implementedAt(
  reads: CodeReads,
  file: Neighbour,
  span: LineSpan,
): Promise<LinkedStatement[]> {
  const owners = await ownersOf(reads.graph, file, "implemented_by");
  const statements = await Promise.all(
    owners.map((owner) => reads.statement(owner.name)),
  );

  return statements.flatMap((statement) =>
    statement && citesSpan(statement, span)
      ? [{ text: statement.text, via: "implemented" as const }]
      : [],
  );
}

/** A test whose run covered a line of the span, and the statements it validates. */
async function coveredAt(
  reads: CodeReads,
  file: Neighbour,
  span: LineSpan,
): Promise<LinkedStatement[]> {
  const runs = await coveringRuns(reads.graph, file, {
    file: span.file,
    ranges: [[span.startLine, span.endLine]],
  });
  const ran = runs.filter((run) => run.hits).map((run) => run.test);

  return statementsValidating(reads, ran, "covered");
}

/** The statements the tests are linked to, whether the test passed (`validated_by`) or failed (`violated_by`), as the graph's `validated_by` edge links both; a statement counts only while its document still links the test's file. */
export async function statementsValidating(
  reads: CodeReads,
  tests: Neighbour[],
  via: StatementReach,
): Promise<LinkedStatement[]> {
  const asked = distinct(tests);
  const ownersOfTest = await testOwners(reads.graph, asked);
  const linked = await Promise.all(
    asked.map((test) => statementsOfTest(reads, test, ownersOfTest(test))),
  );

  return linked.flat().map((statement) => ({ text: statement.text, via }));
}

/** The entities each test's facts name as validated or violated by it, validated first, asked for all the tests together, one read per predicate. */
async function testOwners(
  graph: UtopiaCodeGraph,
  tests: Neighbour[],
): Promise<(test: Neighbour) => Neighbour[]> {
  const ids = tests.map((test) => test.id);
  const [validated, violated] = await Promise.all([
    graph.neighboursOf(ids, "validated_by", "in"),
    graph.neighboursOf(ids, "violated_by", "in"),
  ]);

  return (test) => [
    ...(validated.get(test.id) ?? []),
    ...(violated.get(test.id) ?? []),
  ];
}

/** The statements among `owners`, those the test's facts name as validated or violated by it, whose document still links the test's file. */
async function statementsOfTest(
  reads: CodeReads,
  test: Neighbour,
  owners: Neighbour[],
): Promise<TraceStatement[]> {
  const testFile = testFileOf(reads.graph, test.name);
  const statements = await Promise.all(
    distinct(owners).map((owner) => reads.statement(owner.name)),
  );

  return statements.flatMap((statement) =>
    statement && linksTestFile(statement, testFile) ? [statement] : [],
  );
}

function linksTestFile(
  statement: TraceStatement,
  testFile: string | null,
): boolean {
  return statement.links.some(
    (link) => link.kind === "test" && link.path === testFile,
  );
}

/** The entities on the far side of a predicate pointing at the file or at one of the definitions it defines, asked for the file and its definitions together. */
async function ownersOf(
  graph: UtopiaCodeGraph,
  file: Neighbour,
  predicate: string,
): Promise<Neighbour[]> {
  const definitions = await graph.neighbours(file.id, "defines", "out");
  const ids = [file, ...definitions].map((entity) => entity.id);
  const owners = await graph.neighboursOf(ids, predicate, "in");

  return distinct(ids.flatMap((id) => owners.get(id) ?? []));
}

/** The tests that cover the file or a definition of it, kept when their `.lines` item names lines of the file, those lines counted from the definitions the file's `code:` items list. The `.lines` items of every candidate test file are read together, and only the candidate tests' ranges of the file are decoded and kept. */
async function coveringRuns(
  graph: UtopiaCodeGraph,
  file: Neighbour,
  target: CoverageTarget,
): Promise<CoveringRun[]> {
  const candidates = await ownersOf(graph, file, "covers");
  const byName = new Map(candidates.map((c) => [c.name.toLowerCase(), c]));
  const testFiles = new Set(
    candidates.flatMap((c) => testFileOf(graph, c.name) ?? []),
  );
  const [definitions, lines] = await Promise.all([
    graph.definitions(target.file),
    graph.testRangesOf([...testFiles], target.file, new Set(byName.keys())),
  ]);
  const runOf = runReader(graph, target, definitions);

  return lines.flatMap(({ test, ranges }) => {
    const known = byName.get(test.toLowerCase());

    return known ? runOf(known, ranges) : [];
  });
}

/** One covering test's run of the file, or none when its ranges name no line of it. */
function runReader(
  graph: UtopiaCodeGraph,
  target: CoverageTarget,
  definitions: readonly CodeSpan[],
) {
  return (test: Neighbour, values: string[]): CoveringRun[] => {
    const ranges = absoluteRanges(values, target.file, definitions);
    const hits = ranges.some((range) => withinTarget(range, target));
    const testFile = testFileOf(graph, test.name) ?? "";

    return ranges.length > 0 ? [{ test, testFile, ranges, hits }] : [];
  };
}

async function coveringFile(
  reads: CodeReads,
  testFile: string,
  runs: CoveringRun[],
): Promise<CoveringTest> {
  const own = runs.filter((run) => run.testFile === testFile);
  const statement = await declaredStatement(reads, testFile, own);

  return {
    testFile,
    ...(statement ? { statement: statement.text } : {}),
    ranges: mergeRanges(own.flatMap((run) => run.ranges.map(pairOf))),
  };
}

/** The first statement one of the runs' tests declares that resolves to a statement: an anchor on an acceptance criterion, or on a statement the spec no longer has, is passed over. */
function declaredStatement(
  reads: CodeReads,
  testFile: string,
  runs: CoveringRun[],
): Promise<TraceStatement | null> {
  const tests = new Set(runs.map(({ test }) => test.name.toLowerCase()));

  return firstResolved(reads, reads.graph.testStatements(testFile), (test) =>
    tests.has(test.toLowerCase()),
  );
}

async function firstResolved(
  reads: CodeReads,
  declared: Promise<[string, string][]>,
  wanted: (test: string) => boolean,
): Promise<TraceStatement | null> {
  for (const [test, name] of await declared) {
    const statement = wanted(test) ? await reads.statement(name) : null;

    if (statement) {
      return statement;
    }
  }

  return null;
}

function pairOf({ start, end }: LineRange): [number, number] {
  return [start, end];
}

/** `<repo>:<path>::<title>` names a test of `<path>`. */
function testFileOf(graph: UtopiaCodeGraph, name: string): string | null {
  const qualified = graph.pathOf(name);
  const cut = qualified?.indexOf("::") ?? -1;

  return qualified && cut > 0 ? qualified.slice(0, cut) : null;
}

function citesSpan(statement: TraceStatement, span: LineSpan): boolean {
  return statement.links.some(
    ({ kind, path, line }) =>
      kind === "code" && path === span.file && citesLine(line, span),
  );
}

function citesLine(line: number | undefined, span: LineSpan): boolean {
  return line !== undefined && overlaps(line, line, span);
}

function overlaps(start: number, end: number, span: LineSpan): boolean {
  return start <= span.endLine && span.startLine <= end;
}

function withinTarget(range: LineRange, target: CoverageTarget): boolean {
  return (
    !target.ranges?.length ||
    target.ranges.some(
      ([start, end]) => range.start <= end && start <= range.end,
    )
  );
}
