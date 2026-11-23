// The lines of one test, apart from its item: where the test stands in its file and the ranges it ran in each covered file. They move with every edit above them, so they travel in a small `.lines` item of their own and the test's item, its relations, stays byte for byte as it was.

import type { CoveredChunk, TestDescriptor } from "../../test-report.js";
import { joinFragments, splitToFit, type Fragment } from "../fragments.js";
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
}

/** `<test item id>.lines`, split as a test's item is split when its ranges overflow; none when the runner gave no line and no range. */
export function testLinesItems(lines: TestLines): StatementItem[] {
  const parts = [...rangesByFile(lines.covered)].map(([path, ranges]) =>
    rangesPart(lines.test, path, ranges),
  );
  const head = linesHead(lines.test, lines.descriptor);

  if (head.s.length === 0 && parts.length === 0) {
    return [];
  }

  return splitToFit(`${lines.externalId}.lines`, parts, (group) =>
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

/** A `ranges` value read back: the file it names and its ranges, or null for a value of another shape. */
export function parseRangesValue(
  value: string,
): { path: string; ranges: LineRange[] } | null {
  const match = /^(.+):((?:\d+-\d+,)*\d+-\d+)$/.exec(value);

  if (!match) {
    return null;
  }

  const pairs = match[2].split(",");

  return { path: match[1], ranges: pairs.map(rangeOf) };
}

function rangeOf(pair: string): LineRange {
  const [start, end] = pair.split("-").map(Number);

  return { start, end };
}

/** Whether `<path>:<ranges>` values name `path` with a range holding `line`: the filter a read runs in Lore, since Utopia filters no number. */
export function rangesCover(
  values: readonly string[],
  path: string,
  line: number,
): boolean {
  return values
    .map(parseRangesValue)
    .some(
      (parsed) =>
        parsed?.path === path &&
        parsed.ranges.some((range) => range.start <= line && line <= range.end),
    );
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
    byFile.set(chunk.file, merged(byFile.get(chunk.file) ?? [], chunk));
  }

  return byFile;
}

function merged(ranges: LineRange[], chunk: CoveredChunk): LineRange[] {
  const last = ranges.at(-1);

  return last && chunk.startLine <= last.end + 1
    ? [
        ...ranges.slice(0, -1),
        { start: last.start, end: Math.max(last.end, chunk.endLine) },
      ]
    : [...ranges, { start: chunk.startLine, end: chunk.endLine }];
}
