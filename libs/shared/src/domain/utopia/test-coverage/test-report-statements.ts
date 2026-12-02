// One test run as Utopia statement items: one item per test, keyed on the test's anchor hash (Repository contains SourceFile contains Test), each with the test's attributes, the statements it validates or violates, and the definitions it covers, split by covered file across `#hash` and `#hash.N` when its covered files overflow Utopia's push limits.

import { anchorHashOf } from "../../anchor-hash.js";
import {
  parseSpecAnchors,
  type SpecAnchor,
} from "../../spec-trace/spec-anchor.js";
import { segmentStatements } from "../../spec-segment.js";
import type {
  CoveredChunk,
  TaggedRunResult,
  TestDescriptor,
} from "../../test-report.js";
import {
  joinFragments,
  splitByKey,
  type Fragment,
  type KeyedPart,
} from "../fragments.js";
import {
  blobUrl,
  definitionName,
  fileName,
  statementNames,
  testName,
} from "../names.js";
import {
  attribute,
  knownAs,
  relation,
  sourceFileStatements,
  type Statement,
  type StatementItem,
} from "../statements.js";
import {
  innermostAt,
  rangesByFile,
  testLinesItems,
  type LineRange,
} from "./test-lines.js";
import type { CodeSpan } from "./code-statements.js";

export type { CodeSpan };

export interface TestReportInput {
  repo: string;
  tests: TestDescriptor[];
  results: TaggedRunResult[];
  /** The definitions of each covered file by path, as the code graph holds them: a covered range is named by the definition it ran, never by its lines. */
  definitions?: ReadonlyMap<string, readonly CodeSpan[]>;
  /** The markdown of each spec the descriptors anchor, by path, as it stood at the report's commit: a `path#ordinal` anchor names its statement by that statement's words there. An anchor into a spec not given, or past its last statement, links nothing rather than a statement it may not mean. */
  specs?: ReadonlyMap<string, string>;
}

/** A full 40-character commit id, the only ref a report's `path#ordinal` anchors are read at: GitHub's contents read also takes a branch or tag name, and a short hex such as `deadbeef` can be one, so a spec read there could come from a ref that moves. */
const FULL_COMMIT_SHA = /^[0-9a-f]{40}$/;

export function isFullCommitSha(ref: string): boolean {
  return FULL_COMMIT_SHA.test(ref);
}

/** A report with the statement each of its anchors names, each spec named once. */
interface ReportContext extends TestReportInput {
  statementOf(anchor: SpecAnchor): string | null;
}

/** One test file of a report, its items built only when asked, so a mirror can hold one file's items at a time. */
export interface TestFileItems {
  /** `test:<path>`, the id of the file's first item. */
  key: string;
  items(): StatementItem[];
}

export function testReportItems(input: TestReportInput): StatementItem[] {
  return testReportFiles(input).flatMap((file) => file.items());
}

export function testReportFiles(input: TestReportInput): TestFileItems[] {
  const context = reportContextOf(input);
  const resultById = new Map(
    input.results.map((result) => [result.id, result]),
  );

  return [...testsByFile(input.tests)].map(([path, tests]) => ({
    key: `test:${path}`,
    items: () =>
      [...testsByHash(tests)].flatMap((group) =>
        testItems(context, path, group, resultById),
      ),
  }));
}

/** The specs the report's descriptors anchor, once each: the ones {@link TestReportInput.specs} needs. */
export function anchoredSpecPaths(tests: readonly TestDescriptor[]): string[] {
  const paths = tests.flatMap((test) =>
    parseSpecAnchors(test.spec).map((anchor) => anchor.specPath),
  );

  return [...new Set(paths)];
}

function reportContextOf(input: TestReportInput): ReportContext {
  const named = new Map<string, Map<number, string>>();
  const namesOf = (path: string, markdown: string) => {
    const names =
      named.get(path) ??
      statementNames(input.repo, path, segmentStatements(markdown));

    named.set(path, names);

    return names;
  };

  return {
    ...input,
    statementOf: (anchor) => {
      const markdown = input.specs?.get(anchor.specPath);

      return markdown === undefined
        ? null
        : (namesOf(anchor.specPath, markdown).get(anchor.ordinal) ?? null);
    },
  };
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

/** One test's items: its head and attributes in every item, the files it covers packed after them; a test that covers hundreds of files spans `#hash` and `#hash.N` items, each covered file's parts in the same one whatever else the test covers. Its lines and covered ranges follow in `#hash.lines`. */
function testItems(
  input: ReportContext,
  path: string,
  group: TestDescriptor[],
  resultById: Map<string, TaggedRunResult>,
): StatementItem[] {
  const [descriptor] = group;
  const test = testName(input.repo, path, titleOf(descriptor));
  const results = resultsOf(group, resultById);
  const head = testHead(input, path, group, results);
  const covered = results.flatMap((result) => result.covered ?? []);
  const externalId = `test:${path}#${hashOf(descriptor)}`;
  const { definitions } = input;

  return [
    ...splitByKey(externalId, coverParts(input, test, covered), (part) =>
      joinFragments(head, part),
    ),
    ...testLinesItems({ test, externalId, descriptor, covered, definitions }),
  ];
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
  results: TaggedRunResult[],
): Fragment {
  const title = titleOf(first);
  const test = testName(input.repo, path, title);

  return joinFragments(fileHead(input.repo, path), [
    testAttributes(input, first, test, title),
    { e: [], s: rest.map((descriptor) => knownAs(test, titleOf(descriptor))) },
    ...(results.length === 0
      ? []
      : [outcomeFragment(input, test, first, groupOutcome(results))]),
  ]);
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
  result: TaggedRunResult,
): Fragment {
  const statements = parseSpecAnchors(descriptor.spec).flatMap((anchor) => {
    const statement = context.statementOf(anchor);

    return statement === null ? [] : [statement];
  });
  const phrase = result.passed ? "validated_by" : "violated_by";

  return {
    e: statements.map((statement) => [statement, "Statement", true]),
    s: [
      attribute(test, "outcome", result.passed ? "passed" : "failed"),
      ...statements.map((statement) => relation(statement, phrase, test)),
    ],
  };
}

/** One part per covered definition, and one for the file when a covered range lies outside every definition the file is known to have, each keyed by its file and then by what it names, so the parts of one file share an item. No line reaches the push: an edit that only moves lines leaves the item as it was. */
function coverParts(
  input: TestReportInput,
  test: string,
  covered: CoveredChunk[],
): KeyedPart<Fragment>[] {
  return [...rangesByFile(covered)].flatMap(([path, ranges]) => {
    const file = fileName(input.repo, path);
    const { symbols, outside } = coveredSymbols(
      input.definitions?.get(path) ?? [],
      ranges,
    );
    const definitions = symbols.map((symbol) => {
      const definition = definitionName(input.repo, path, symbol);

      return keyed(path, definition, definitionCover(test, file, definition));
    });

    return outside
      ? [keyed(path, file, fileCover(test, file)), ...definitions]
      : definitions;
  });
}

function keyed(
  path: string,
  name: string,
  part: Fragment,
): KeyedPart<Fragment> {
  return { keys: [path, name], part };
}

function definitionCover(
  test: string,
  file: string,
  definition: string,
): Fragment {
  return {
    e: [
      [file, "SourceFile", true],
      [definition, "CodeDefinition", true],
    ],
    s: [
      relation(file, "defines", definition),
      relation(test, "covers", definition),
    ],
  };
}

function fileCover(test: string, file: string): Fragment {
  return {
    e: [[file, "SourceFile", true]],
    s: [relation(test, "covers", file)],
  };
}

/** The innermost definitions the ranges overlap, sorted by symbol, and whether some range overlaps none. */
function coveredSymbols(
  definitions: readonly CodeSpan[],
  ranges: LineRange[],
): { symbols: string[]; outside: boolean } {
  const perRange = ranges.map((range) => innermostAt(definitions, range));
  const symbols = perRange.flat().map((definition) => definition.symbol);

  return {
    symbols: [...new Set(symbols)].sort(),
    outside: perRange.some((innermost) => innermost.length === 0),
  };
}
