// The lines of one test, apart from its item: where the test stands in its file and the ranges it ran in each covered file. They move with every edit above them, so they travel in a small `.lines` item of their own and the test's item, its relations, stays byte for byte as it was. A covered range counts from the definition that holds it, so a shift outside that definition leaves the item as it was; only a line in no definition stays absolute.

import type { CoveredChunk, TestDescriptor } from "../../test-report.js";
import type { CodeSpan } from "./code-statements.js";
import { joinFragments, splitByKey, type Fragment } from "../fragments.js";
import { attribute, type StatementItem } from "../statements.js";

export interface LineRange {
  start: number;
  end: number;
}

/** What one test's `.lines` item says: the test, its id and the descriptor whose lines it carries, and what the test's results covered. */
export interface TestLines {
  test: string;
  externalId: string;
  descriptor: TestDescriptor;
  covered: CoveredChunk[];
  /** The definitions of each covered file: a covered line is written relative to the definition holding it. */
  definitions?: ReadonlyMap<string, readonly CodeSpan[]>;
}

/** `<test item id>.lines`, split by covered file as a test's item is split when its ranges overflow; none when the runner gave no line and no range. */
export function testLinesItems(lines: TestLines): StatementItem[] {
  const parts = [...rangesByFile(lines.covered)].flatMap(([path, ranges]) =>
    relativeRanges(path, ranges, lines.definitions?.get(path) ?? []).map(
      ([name, named]) => ({
        keys: [path, name] as const,
        part: rangesPart(lines.test, name, named),
      }),
    ),
  );
  const head = linesHead(lines.test, lines.descriptor);

  if (head.s.length === 0 && parts.length === 0) {
    return [];
  }

  return splitByKey(`${lines.externalId}.lines`, parts, (group) =>
    joinFragments(head, group),
  );
}

function linesHead(test: string, descriptor: TestDescriptor): Fragment {
  const { startLine, endLine } = descriptor;

  return {
    e: [[test, "Test", true]],
    s: [
      ...(startLine === undefined
        ? []
        : [attribute(test, "line_start", String(startLine))]),
      ...(endLine === undefined
        ? []
        : [attribute(test, "line_end", String(endLine))]),
    ],
  };
}

function rangesPart(test: string, path: string, ranges: LineRange[]): Fragment {
  return { e: [], s: [attribute(test, "ranges", rangesValue(path, ranges))] };
}

/** `<path>:<a-b,c-d>`: one `ranges` value per covered file, the file named in the value since the attribute sits on the test. */
export function rangesValue(path: string, ranges: LineRange[]): string {
  return `${path}:${ranges.map(({ start, end }) => `${start}-${end}`).join(",")}`;
}

/** A `ranges` value read back: the file it names, the symbol its lines count from when it has one (`<path>#<symbol>:<ranges>`), and its ranges, or null for a value of another shape. */
export function parseRangesValue(
  value: string,
): { path: string; symbol?: string; ranges: LineRange[] } | null {
  const match = /^(.+?)(?:#([^:#]+))?:((?:\d+-\d+,)*\d+-\d+)$/.exec(value);

  if (!match) {
    return null;
  }

  const [, path, symbol, pairs] = match;
  const ranges = pairs.split(",").map(rangeOf);

  return symbol ? { path, symbol, ranges } : { path, ranges };
}

function rangeOf(pair: string): LineRange {
  const [start, end] = pair.split("-").map(Number);

  return { start, end };
}

/** Whether values name `path` with a range holding `line`: the filter a read runs in Lore, since Utopia filters no number. A value with a symbol counts from the start of that symbol's definition in `definitions` and covers nothing when the definition is not there. */
export function rangesCover(
  values: readonly string[],
  path: string,
  line: number,
  definitions: readonly CodeSpan[] = [],
): boolean {
  return values.map(parseRangesValue).some((parsed) => {
    const offset =
      parsed?.path === path ? countedFrom(parsed.symbol, definitions) : null;

    return (
      offset !== null &&
      parsed!.ranges.some(
        (range) => offset + range.start <= line && line <= offset + range.end,
      )
    );
  });
}

/** The ranges values name for `path`, as the file's own 1-based lines: a value with a symbol counts from that symbol's definition in `definitions` and gives nothing when the definition is not there. */
export function absoluteRanges(
  values: readonly string[],
  path: string,
  definitions: readonly CodeSpan[] = [],
): LineRange[] {
  return values.map(parseRangesValue).flatMap((parsed) => {
    const offset =
      parsed?.path === path ? countedFrom(parsed.symbol, definitions) : null;

    return offset === null
      ? []
      : parsed!.ranges.map(({ start, end }) => ({
          start: offset + start,
          end: offset + end,
        }));
  });
}

/** The line a value's ranges count from: 0 for a value with no symbol, the first line of the symbol's definition, or null when the definition is not among them. */
function countedFrom(
  symbol: string | undefined,
  definitions: readonly CodeSpan[],
): number | null {
  return symbol === undefined
    ? 0
    : (definitions.find((definition) => definition.symbol === symbol)?.start ??
        null);
}

/** Each file's covered ranges sorted by path and line, with overlapping and adjacent ranges merged into one. */
export function rangesByFile(
  covered: CoveredChunk[],
): Map<string, LineRange[]> {
  const sorted = [...covered].sort(
    (a, b) => a.file.localeCompare(b.file) || a.startLine - b.startLine,
  );
  const byFile = new Map<string, LineRange[]>();

  for (const chunk of sorted) {
    byFile.set(
      chunk.file,
      merged(byFile.get(chunk.file) ?? [], {
        start: chunk.startLine,
        end: chunk.endLine,
      }),
    );
  }

  return byFile;
}

function merged(ranges: LineRange[], range: LineRange): LineRange[] {
  const last = ranges.at(-1);

  return last && range.start <= last.end + 1
    ? [
        ...ranges.slice(0, -1),
        { start: last.start, end: Math.max(last.end, range.end) },
      ]
    : [...ranges, range];
}

/** The absolute ranges outside every definition, then one entry per definition by symbol, its lines counted from its start. */
function relativeRanges(
  path: string,
  ranges: LineRange[],
  definitions: readonly CodeSpan[],
): [string, LineRange[]][] {
  const holders = new Map<string, LineRange[]>();

  ranges
    .flatMap((range) => segmentsByHolder(definitions, range))
    .forEach(({ holder, segment }) => {
      const name = holder ? `${path}#${holder.symbol}` : path;
      const offset = holder?.start ?? 0;
      const shifted = {
        start: segment.start - offset,
        end: segment.end - offset,
      };

      holders.set(name, merged(holders.get(name) ?? [], shifted));
    });

  return [...holders].sort(([a], [b]) => nameOrder(path, a, b));
}

/** The file itself first, then its definitions by name. */
function nameOrder(path: string, a: string, b: string): number {
  return Number(b === path) - Number(a === path) || a.localeCompare(b);
}

/** The range cut wherever a definition starts or ends, each piece with the innermost definition holding it, none outside every definition. */
function segmentsByHolder(
  definitions: readonly CodeSpan[],
  range: LineRange,
): { holder?: CodeSpan; segment: LineRange }[] {
  const cuts = definitions
    .flatMap(({ start, end }) => [start, end + 1])
    .filter((line) => line > range.start && line <= range.end);
  const starts = [...new Set([range.start, ...cuts])].sort((a, b) => a - b);

  return starts.map((start, index) => {
    const segment = { start, end: (starts[index + 1] ?? range.end + 1) - 1 };
    const [holder] = innermostAt(definitions, segment).sort((a, b) =>
      a.symbol.localeCompare(b.symbol),
    );

    return { holder, segment };
  });
}

/** The definitions overlapping the range that hold no other overlapping one: a method, not the class around it. */
export function innermostAt(
  definitions: readonly CodeSpan[],
  range: LineRange,
): CodeSpan[] {
  const overlapping = definitions.filter(
    (definition) =>
      definition.start <= range.end && definition.end >= range.start,
  );
  const holdsAnother = (outer: CodeSpan) =>
    overlapping.some(
      (inner) =>
        inner !== outer && inner.start >= outer.start && inner.end <= outer.end,
    );

  return overlapping.filter((definition) => !holdsAnother(definition));
}
