import { createHash } from "node:crypto";
import {
  isTestLinesId,
  parseStoredTuple,
  rangesNaming,
  storedTestRanges,
  type StoredTestLines,
  type StoredTestRanges,
} from "../../../domain/utopia/test-coverage/stored-items.js";
import type { CoverageFileEntry } from "./mirrored-docs-pg.js";

type IndexedCoverage =
  ReadonlyMap<string, CoverageFileEntry> | null | undefined;

export function coverageView(file: string, tests: ReadonlySet<string>): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([...tests].sort()))
    .digest("hex");

  return `ranges ${file} ${digest}`;
}

/** Old installations have no index, and old test files in a migrated install still carry their item ids. */
export async function coverageBatches(
  paths: readonly string[],
  indexed: IndexedCoverage,
  legacyIds: (path: string) => Promise<string[]>,
): Promise<string[][]> {
  if (!indexed) {
    return Promise.all(paths.map(legacyIds));
  }

  return paths.map((path) => {
    const entry = indexed.get(path);

    return entry && "ids" in entry ? entry.ids.filter(isTestLinesId) : [];
  });
}

/** Keep the candidate and file ordering of the existing mirror read. */
export function chooseRanges(
  paths: readonly string[],
  indexed: IndexedCoverage,
  legacy: readonly StoredTestRanges[][],
  wanted: (test: string) => boolean,
): StoredTestRanges[] {
  return paths.flatMap((path, position) => {
    const entry = indexed?.get(path);

    return entry && "ranges" in entry
      ? entry.ranges.filter(({ test }) => wanted(test))
      : legacy[position];
  });
}

export function readTestRanges(
  content: string,
  wanted: (test: string) => boolean,
  file: string,
): StoredTestRanges[] {
  const tuple = parseStoredTuple(content);

  return tuple ? storedTestRanges(tuple, wanted, file) : [];
}

export function narrowTestLines(
  lines: StoredTestLines[],
  wanted: (test: string) => boolean,
  file: string,
): StoredTestRanges[] {
  return lines
    .filter(({ test }) => wanted(test))
    .map(({ test, ranges }) => ({ test, ranges: rangesNaming(ranges, file) }));
}
