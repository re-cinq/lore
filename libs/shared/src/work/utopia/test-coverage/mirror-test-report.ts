// Mirrors one test run into the repo's Utopia knowledge base, one test file at a time: a file's items are built, pushed four at a time, and the items the last push had and this one has not are tombstoned, before the next file is built; a deleted test file's items are tombstoned from the ledger.

import {
  anchoredSpecPaths,
  isFullCommitSha,
  testReportFiles,
  type TestFileItems,
  type TestReportInput,
} from "../../../domain/utopia/test-coverage/test-report-statements.js";
import type { TestDescriptor } from "../../../domain/test-report.js";
import { mapWithLimit } from "../../../lib/concurrency/map-with-limit.js";
import { tombstone } from "../../../domain/utopia/statements.js";
import {
  CONCURRENCY,
  combineOutcomes,
  mirrorKeyedItems,
  pushItems,
  type LedgeredMirrorDeps,
  type MirrorOutcome,
} from "../push-items.js";

export type TestReportMirrorDeps = LedgeredMirrorDeps;

const NOTHING: MirrorOutcome = {
  items: 0,
  created: 0,
  updated: 0,
  unchanged: 0,
  failed: [],
};

export async function mirrorTestReport(
  deps: TestReportMirrorDeps,
  input: TestReportInput,
): Promise<MirrorOutcome> {
  let outcome = NOTHING;
  let dropped = false;

  for (const file of testReportFiles(input)) {
    const pushed = await mirrorTestFile(deps, file);

    outcome = combineOutcomes(outcome, pushed.outcome);
    dropped ||= pushed.dropped;
  }

  if (dropped) {
    await deps.sweepMissing();
  }

  return outcome;
}

/** A spec at the commit a report's anchors were counted at: null only when the commit holds no such file; a failed read (a rate limit, a 5xx) throws. */
export type StrictSpecRead = (path: string) => Promise<string | null>;

/** The markdown of every spec the descriptors anchor, each read directly at the report's commit, by path. A spec the commit does not hold is left out, so its anchors link nothing; a read that fails throws, so an outage never pushes a test without its statements. */
export async function anchoredSpecsAt(
  read: StrictSpecRead,
  tests: readonly TestDescriptor[],
): Promise<Map<string, string>> {
  const paths = anchoredSpecPaths(tests);
  const contents = await mapWithLimit(paths, CONCURRENCY, read);

  return new Map(
    paths.flatMap((path, index) => {
      const markdown = contents[index];

      return markdown === null ? [] : [[path, markdown] as const];
    }),
  );
}

/** A repository's files at any commit, read so a missing file and a failed read stay apart. */
export interface FilesAtRef {
  readStrict(path: string, ref: string): Promise<string | null>;
}

/** {@link anchoredSpecsAt} the commit `anchoredAt` names; no spec when no commit is known, or when it is no full commit id, so the anchors link nothing rather than a statement of another version or of a branch that moves. */
export function anchoredSpecsIn(
  files: FilesAtRef,
  anchoredAt: string | null,
  tests: readonly TestDescriptor[],
): Promise<Map<string, string>> {
  return anchoredAt !== null && isFullCommitSha(anchoredAt)
    ? anchoredSpecsAt((path) => files.readStrict(path, anchoredAt), tests)
    : Promise.resolve(new Map());
}

/** One file's items and the tombstones of its parts gone since the last push. */
function mirrorTestFile(
  deps: TestReportMirrorDeps,
  file: TestFileItems,
): Promise<{ outcome: MirrorOutcome; dropped: boolean }> {
  return mirrorKeyedItems(deps, file.key, file.items());
}

/** Every id the ledger holds for each deleted file, plus the bare `test:<path>` a file pushed before the per-test shape carried, then the file's row cleared and the source swept once. */
export async function tombstoneTestFiles(
  deps: TestReportMirrorDeps,
  paths: string[],
): Promise<MirrorOutcome> {
  let outcome = NOTHING;

  for (const path of paths) {
    const key = `test:${path}`;
    const ids = await deps.ledger.pushedFor(key);

    outcome = combineOutcomes(
      outcome,
      await pushItems(deps, [...ids, key].map(tombstone)),
    );
    await deps.ledger.record(key, []);
  }

  if (outcome.items > 0) {
    await deps.sweepMissing();
  }

  return outcome;
}
