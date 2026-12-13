// One test run as Utopia statement items: one item per test, keyed on the test's anchor hash (Repository contains SourceFile contains Test), each with the test's attributes, the statements it validates or violates, and the definitions it covers, split by covered file across `#hash` and `#hash.N` when its covered files overflow Utopia's push limits.

import { anchorHashOf } from "../../anchor-hash.js";
import { parseSpecAnchors } from "../../spec-trace/spec-anchor.js";
import type { TaggedRunResult, TestDescriptor } from "../../test-report.js";
import { joinFragments, splitByKey, type Fragment } from "../fragments.js";
import { blobUrl, fileName, testName } from "../names.js";
import {
  attribute,
  knownAs,
  relation,
  sourceFileStatements,
  type Statement,
  type StatementItem,
} from "../statements.js";
import { testLinesItems } from "./test-lines.js";
import type { TestCovers } from "./coverage-edge-sets.js";
import { coverParts } from "./cover-parts.js";
import type { EdgeRelation, TestPlace } from "../edges/edge-assumptions.js";
import {
  reportContextOf,
  type ReportContext,
  type TestReportInput,
} from "./report-context.js";
import type { EdgePlan } from "../edges/edge-plan.js";
import type { EdgePhases } from "../edges/edge-phases.js";
import {
  testFileEdges,
  type CoversOf,
  type ItemsShape,
  type TestOutcome,
  type TestReportShape,
} from "./test-file-edges.js";

export type { TestReportShape } from "./test-file-edges.js";

export type { TestReportInput } from "./report-context.js";

/** One test file of a report, its items built only when asked, so a mirror can hold one file's items at a time. */
export interface TestFileItems {
  /** `test:<path>`, the id of the file's first item. */
  key: string;
  items(): StatementItem[];
  /** Whether any of the file's relations is written as edges; a file built with every relation in its items writes and deletes no set, so it never clears what another writer wrote. */
  writesEdges: boolean;
  /** The file's edge sets that fit one request, and those whose relations stay in the items. */
  edgeSets(): EdgePlan;
  /** The same file built under other phases: what a write takes once its lock read the repository's states as they stand. */
  under(phases: EdgePhases): TestFileItems;
}

export function testReportItems(input: TestReportInput): StatementItem[] {
  return testReportFiles(input).flatMap((file) => file.items());
}

export function testReportFiles(
  input: TestReportInput,
  shape: TestReportShape = {},
): TestFileItems[] {
  const context = reportContextOf(input);
  const resultById = new Map(
    input.results.map((result) => [result.id, result]),
  );

  return [...testsByFile(input.tests)].map(([path, tests]) =>
    testFileOf({ context, path, resultById }, tests, shape),
  );
}

/** One test file of a report, and what its tests share while it is built. */
interface TestFile {
  context: ReportContext;
  path: string;
  resultById: Map<string, TaggedRunResult>;
}

function testFileOf(
  file: TestFile,
  tests: TestDescriptor[],
  shape: TestReportShape,
): TestFileItems {
  const groups = testsByHash(tests);
  const sources = edgeSourcesOf(file, groups);
  const built = (phases?: EdgePhases): TestFileItems => {
    const edges = testFileEdges(sources, { ...shape, phases });

    return {
      key: `test:${file.path}`,
      writesEdges: (phases?.size ?? 0) > 0,
      items: () =>
        groups.flatMap((group) => testItems(file, group, edges.items())),
      edgeSets: edges.plan,
      under: built,
    };
  };

  return built(shape.phases);
}

/** What the file's edge sets are built from: its coverage, its tests' outcomes and the cover parts of each test. */
function edgeSourcesOf(file: TestFile, groups: TestDescriptor[][]) {
  return {
    coverage: {
      repo: file.context.repo,
      testPath: file.path,
      runs: groups
        .filter((group) => resultsOf(group, file.resultById).length > 0)
        .map((group) => ({
          test: testPlaceOf(file, group[0]),
          covered: coveredOf(file, group),
        })),
      tests: () => groups.map((group) => testCovers(file, group)),
    },
    outcomes: () => groups.flatMap((group) => outcomeOf(file, group)),
    coversOf: coversOf(file),
  };
}

function coversOf({ context }: TestFile): CoversOf {
  return (test, covered) => coverParts(context, test, covered);
}

/** The specs the report's descriptors anchor, once each: the ones {@link TestReportInput.specs} needs. */
export function anchoredSpecPaths(tests: readonly TestDescriptor[]): string[] {
  const paths = tests.flatMap((test) =>
    parseSpecAnchors(test.spec).map((anchor) => anchor.specPath),
  );

  return [...new Set(paths)];
}

function testsByFile(tests: TestDescriptor[]): Map<string, TestDescriptor[]> {
  const byFile = new Map<string, TestDescriptor[]>();

  for (const test of tests) {
    byFile.set(test.file, [...(byFile.get(test.file) ?? []), test]);
  }

  return byFile;
}

/** The descriptors of one file by anchor hash: several share one when it.each rows declare on one line. */
function testsByHash(tests: TestDescriptor[]): TestDescriptor[][] {
  const byHash = new Map<string, TestDescriptor[]>();

  for (const test of tests) {
    const hash = hashOf(test);

    byHash.set(hash, [...(byHash.get(hash) ?? []), test]);
  }

  return [...byHash.values()];
}

/** The descriptor's own anchor hash, else the hash of its title, else its first line: what names the item when the producer read no line. */
function hashOf(descriptor: TestDescriptor): string {
  return (
    descriptor.anchorHash ??
    anchorHashOf(titleOf(descriptor)) ??
    `l${descriptor.startLine ?? 0}`
  );
}

/** One test's items: its head and attributes in every item, the files it covers packed after them; a test that covers hundreds of files spans `#hash` and `#hash.N` items, each covered file's parts in the same one whatever else the test covers. Its lines and covered ranges follow in `#hash.lines`. A test whose covers go to its file's edge set has its head alone in `#hash`, and only its own lines in `#hash.lines`. */
function testItems(
  file: TestFile,
  group: TestDescriptor[],
  shape: ItemsShape,
): StatementItem[] {
  const { context, path } = file;
  const row = testRowOf(file, group);
  const heads = () =>
    splitByKey(row.externalId, shape.covers(row.test, row.covered), (part) =>
      joinFragments(testHead(context, path, group, { ...row, ...shape }), part),
    );

  return [
    ...(shape.heads ? heads() : []),
    ...(shape.lines ? linesItems(row, context, shape) : []),
  ];
}

/** The test's `.lines` items: where it stands, and the ranges it covered while they stay in the items. */
function linesItems(
  row: ReturnType<typeof testRowOf>,
  context: ReportContext,
  { ranges }: ItemsShape,
): StatementItem[] {
  return testLinesItems({
    ...row,
    ...context,
    covered: ranges ? row.covered : [],
  });
}

/** What a group's items are built from: its first descriptor, its name and id, its results and every range its runs covered. */
function testRowOf(file: TestFile, group: TestDescriptor[]) {
  const [descriptor] = group;

  return {
    descriptor,
    test: testName(file.context.repo, file.path, titleOf(descriptor)),
    externalId: `test:${file.path}#${hashOf(descriptor)}`,
    results: resultsOf(group, file.resultById),
    covered: coveredOf(file, group),
  };
}

function coveredOf(file: TestFile, group: TestDescriptor[]) {
  return resultsOf(group, file.resultById).flatMap(
    (result) => result.covered ?? [],
  );
}

/** The group's outcome, from its first descriptor, and the statements its anchors name; none when no member ran. */
function outcomeOf(file: TestFile, group: TestDescriptor[]): TestOutcome[] {
  const [descriptor] = group;
  const results = resultsOf(group, file.resultById);

  if (results.length === 0) {
    return [];
  }
  const statements = parseSpecAnchors(descriptor.spec).flatMap(
    (anchor) => file.context.placeOf(anchor) ?? [],
  );

  return [
    {
      test: testPlaceOf(file, descriptor),
      passed: groupOutcome(results).passed,
      statements,
    },
  ];
}

function testPlaceOf(file: TestFile, descriptor: TestDescriptor): TestPlace {
  const { startLine, endLine } = descriptor;

  return {
    repo: file.context.repo,
    path: file.path,
    title: titleOf(descriptor),
    // A runner that gave only the first line: the test stands on that one line, as the items' reads take it.
    ...(startLine ? { lines: [startLine, endLine ?? startLine] } : {}),
  };
}

/** The cover parts of one test, as {@link testItems} packs them, for its file's edge sets. */
function testCovers(file: TestFile, group: TestDescriptor[]): TestCovers {
  const [descriptor] = group;
  const test = testName(file.context.repo, file.path, titleOf(descriptor));

  return { test, parts: coversOf(file)(test, coveredOf(file, group)) };
}

function resultsOf(
  group: TestDescriptor[],
  resultById: Map<string, TaggedRunResult>,
): TaggedRunResult[] {
  return group.flatMap((descriptor) => {
    const result = resultById.get(descriptor.id);

    return result ? [result] : [];
  });
}

/** The file's head, the first descriptor's attributes, the other descriptors' titles as known_as, and the group's outcome when any member ran. */
function testHead(
  input: ReportContext,
  path: string,
  [first, ...rest]: TestDescriptor[],
  { results, leftOut }: HeadOutcome,
): Fragment {
  const title = titleOf(first);
  const test = testName(input.repo, path, title);

  const outcome = { results, leftOut };

  return joinFragments(fileHead(input.repo, path), [
    testAttributes(input, first, test, title),
    { e: [], s: rest.map((descriptor) => knownAs(test, titleOf(descriptor))) },
    ...(results.length === 0
      ? []
      : [outcomeFragment(input, test, first, outcome)]),
  ]);
}

/** The group's results, and the relations its items leave to the edges. */
interface HeadOutcome {
  results: TaggedRunResult[];
  leftOut(relation: EdgeRelation): boolean;
}

/** Failed when any member failed, passed when every member with a result passed. */
function groupOutcome(results: TaggedRunResult[]): TaggedRunResult {
  return {
    id: results[0].id,
    passed: results.every((result) => result.passed),
    covered: null,
  };
}

function fileHead(repo: string, path: string): Fragment {
  const file = fileName(repo, path);

  return {
    e: [
      [repo, "Repository", true],
      [file, "SourceFile", true],
    ],
    s: [relation(repo, "contains", file), ...sourceFileStatements(file, path)],
  };
}

function testAttributes(
  input: TestReportInput,
  descriptor: TestDescriptor,
  test: string,
  title: string,
): Fragment {
  return {
    e: [[test, "Test", true]],
    s: [
      relation(fileName(input.repo, descriptor.file), "contains", test),
      attribute(test, "title", title),
      knownAs(test, title),
      attribute(test, "path", descriptor.file),
      ...anchorAttribute(test, descriptor),
      attribute(test, "permalink", `${blobUrl(input.repo)}/${descriptor.file}`),
    ],
  };
}

/** The title as written in the it() call: a runner that names a test by its describe chain joins it with ` > ` and lists the chain as `suite`, and spec links are labelled with the title alone. */
function titleOf(descriptor: TestDescriptor): string {
  const chain = (descriptor.suite ?? []).map((name) => `${name} > `).join("");

  return descriptor.name.startsWith(chain)
    ? descriptor.name.slice(chain.length)
    : descriptor.name;
}

/** The anchor hash names the test wherever it stands; its lines are left out, since a line added above it would change the item and Utopia would re-extract it. */
function anchorAttribute(
  test: string,
  descriptor: TestDescriptor,
): Statement[] {
  return descriptor.anchorHash === undefined
    ? []
    : [attribute(test, "anchor_hash", descriptor.anchorHash)];
}

/** The statements the descriptor's anchors name, each resolved against its spec at the report's commit; an anchor that names none links nothing. */
function outcomeFragment(
  context: ReportContext,
  test: string,
  descriptor: TestDescriptor,
  { results, leftOut }: HeadOutcome,
): Fragment {
  const result = groupOutcome(results);
  const phrase = result.passed ? "validated_by" : "violated_by";
  const anchors = leftOut(phrase) ? [] : parseSpecAnchors(descriptor.spec);
  const statements = anchors.flatMap(
    (anchor) => context.statementOf(anchor) ?? [],
  );

  return {
    e: statements.map((statement) => [statement, "Statement", true]),
    s: [
      attribute(test, "outcome", result.passed ? "passed" : "failed"),
      ...statements.map((statement) => relation(statement, phrase, test)),
    ],
  };
}
