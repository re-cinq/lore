// The cover parts of one test's items: one per covered definition, and one for its file when a covered range lies outside every definition, each keyed by its file and what it names. They pack into a test's `test:` items, or, with the edge route on, become its file's edge set.

import type { CoveredChunk } from "../../test-report.js";
import type { CodeSpan } from "../../code-span.js";
import type { Fragment, KeyedPart } from "../fragments.js";
import { definitionName, fileName } from "../names.js";
import { relation } from "../statements.js";
import type { TestReportInput } from "./test-report-statements.js";
import { innermostAt, rangesByFile, type LineRange } from "./test-lines.js";

/** One part per covered definition, and one for the file when a covered range lies outside every definition the file is known to have, each keyed by its file and then by what it names, so the parts of one file share an item. No line reaches the push: an edit that only moves lines leaves the item as it was. */
export function coverParts(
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
