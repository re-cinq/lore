// Mirrors one test run into the repo's Utopia knowledge base, one test file at a time: a file's items are built, pushed four at a time, and the items the last push had and this one has not are tombstoned, before the next file is built; a deleted test file's items are tombstoned from the ledger.

import {
  anchoredSpecPaths,
  testReportFiles,
  type TestFileItems,
  type TestReportInput,
} from "../../../domain/utopia/test-coverage/test-report-statements.js";
import { isFullCommitSha } from "../../../domain/commit-sha.js";
import type { TestDescriptor } from "../../../domain/test-report.js";
import {
  isTestLinesId,
  storedTestLines,
  type StoredTestRanges,
} from "../../../domain/utopia/test-coverage/stored-items.js";
import { parseRangesValue } from "../../../domain/utopia/test-coverage/test-lines.js";
import type { OwedSweep } from "../docs/mirror-document.js";
import {
  writeEdgeSets,
  type EdgeWriterDeps,
} from "../edges/write-edge-sets.js";
import { NO_EDGE_PLAN } from "../../../domain/utopia/edges/edge-plan.js";
import { mapWithLimit } from "../../../lib/concurrency/map-with-limit.js";
import {
  tombstone,
  type StatementItem,
} from "../../../domain/utopia/statements.js";
import {
  CONCURRENCY,
  combineKeyed,
  combineOutcomes,
  mirrorKeyedItems,
  pushItemsNamingFailed,
  type KeyedOutcome,
  type LedgeredMirrorDeps,
  type MirrorOutcome,
} from "../push-items.js";

/** `edges`, when the edge route is on: each test file's covers go to its edge set instead of its `test:` items. */
export interface TestReportMirrorDeps extends LedgeredMirrorDeps {
  edges?: EdgeWriterDeps;
}

/** {@link TestReportMirrorDeps} for tombstoning deleted files: where a sweep that failed after them is recorded as owed, so a backfill sweeps once more. */
export interface TestTombstoneDeps extends TestReportMirrorDeps {
  owedSweep?: OwedSweep;
}

/** Projects the exact live .lines values onto their covered source files. */
export function coverageRangesByFile(
  statements: readonly StatementItem[],
): ReadonlyMap<string, StoredTestRanges[]> {
  const entries = statements
    .filter(({ externalId }) => isTestLinesId(externalId))
    .flatMap(storedTestLines)
    .flatMap(({ test, ranges }) =>
      rangesBySource(ranges).map(
        ([path, values]) => [path, { test, ranges: values }] as const,
      ),
    );
  const result = new Map<string, StoredTestRanges[]>();

  for (const [path, testRanges] of entries) {
    const covered = result.get(path) ?? [];

    covered.push(testRanges);
    result.set(path, covered);
  }

  return result;
}

function rangesBySource(ranges: readonly string[]): [string, string[]][] {
  const bySource = new Map<string, string[]>();

  for (const range of ranges) {
    const path = parseRangesValue(range)?.path;

    if (path) {
      const values = bySource.get(path) ?? [];

      values.push(range);
      bySource.set(path, values);
    }
  }

  return [...bySource];
}

export async function mirrorTestReport(
  deps: TestReportMirrorDeps,
  input: TestReportInput,
): Promise<MirrorOutcome> {
  return combineKeyed(await mirrorTestReportByKey(deps, input));
}

/** {@link mirrorTestReport}, one outcome per `test:<path>`. */
export function mirrorTestReportByKey(
  deps: TestReportMirrorDeps,
  input: TestReportInput,
): Promise<KeyedOutcome[]> {
  return mirrorTestFilesByKey(
    deps,
    testReportFiles(input, {
      phases: deps.edges?.phases,
      limits: deps.edges?.limits,
    }),
  );
}

/** The given test files of a report, one after the other, one outcome per `test:<path>`: what a knowledge layer's write takes. The source is swept once when any test was dropped. */
export async function mirrorTestFilesByKey(
  deps: TestReportMirrorDeps,
  files: readonly TestFileItems[],
): Promise<KeyedOutcome[]> {
  const keyed: KeyedOutcome[] = [];
  let dropped = false;

  for (const file of files) {
    const pushed = await mirrorTestFile(deps, file);

    keyed.push({ key: file.key, outcome: pushed.outcome });
    dropped ||= pushed.dropped;
  }

  if (dropped) {
    await deps.sweepMissing();
  }

  return keyed;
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

/** One file's items and the tombstones of its parts gone since the last push; a file mirrored again after a deletion whose tombstones failed takes its live ids out of the ones still pending, so a retry never tombstones them. A file whose covers are edges then writes its edge set, under the same file lock, after its items. Under a lock that reads the repository's states, the file's items and sets are built from the phases read there, so a state changed since the push began is written as it stands now. */
async function mirrorTestFile(
  deps: TestReportMirrorDeps,
  given: TestFileItems,
): Promise<{ outcome: MirrorOutcome; dropped: boolean }> {
  return withTestFileWrite(deps, given.key, async (locked, beforePush) => {
    const { file, edges } = await fileUnderLock(locked, given);
    const current = file.items();
    const pushed = await mirrorKeyedItems(locked, file.key, current);

    await keepPendingNotLive(locked, pendingKeyOf(file.key), current);

    if (!edges || !file.writesEdges) {
      return pushed;
    }
    const plan = { key: file.key, plan: file.edgeSets() };
    const written = await writeEdgeSets(edges, locked.ledger, plan, beforePush);

    return { ...pushed, outcome: combineOutcomes(pushed.outcome, written) };
  });
}

/** The file and its edge writer under the phases the held lock reads; as built, when there is no edge writer or the ledger holds no lock. */
async function fileUnderLock(
  deps: TestReportMirrorDeps,
  file: TestFileItems,
): Promise<{ file: TestFileItems; edges?: EdgeWriterDeps }> {
  const { edges, ledger } = deps;

  if (!edges || !ledger.edgePhases) {
    return { file, edges };
  }
  const phases = await ledger.edgePhases();

  return { file: file.under(phases), edges: { ...edges, phases } };
}

/** The file's write under its lock when the ledger holds one: every push, the edge set's parts too, passes the lock's check first. */
function withTestFileWrite<Result>(
  deps: TestReportMirrorDeps,
  key: string,
  write: (deps: TestReportMirrorDeps, beforePush?: Check) => Promise<Result>,
): Promise<Result> {
  const locked = (ledger: TestReportMirrorDeps["ledger"], beforePush: Check) =>
    write(
      { ...deps, ledger, push: (pushed) => deps.push(pushed, beforePush) },
      beforePush,
    );

  return deps.ledger.withTestFileWrite?.(key, locked) ?? write(deps);
}

type Check = () => Promise<void>;

/** The pending ids of a key, less the ones live again; none left clears them. */
async function keepPendingNotLive(
  deps: TestReportMirrorDeps,
  pendingKey: string,
  current: StatementItem[],
): Promise<void> {
  const pending = await deps.ledger.pushedFor(pendingKey);

  if (pending.length === 0) {
    return;
  }
  const live = new Set(current.map((pushed) => pushed.externalId));

  await deps.ledger.record(
    pendingKey,
    pending.filter((externalId) => !live.has(externalId)),
  );
}

/** The ledger key a test file's tombstones that did not land wait under: a leading `/`, which no repository path starts with, so it is told apart from every document and kept apart from the file's `test:<path>` row, which no longer names the file once it is deleted. */
function pendingKeyOf(testKey: string): string {
  return `/tombstone:${testKey}`;
}

/** The prefix of every key {@link pendingKeyOf} makes. */
export const PENDING_TEST_TOMBSTONES = pendingKeyOf("test:");

/** Every id the ledger holds for each deleted file, plus the bare `test:<path>` a file pushed before the per-test shape carried and the tombstones an earlier deletion left pending; the file's row is cleared, the ids whose tombstone did not land are kept under `/tombstone:test:<path>` for a later run to retry, and the source is swept once when anything was tombstoned, also when a later file's ledger read or write stops the run, a sweep that fails being recorded as owed. */
export async function tombstoneTestFiles(
  deps: TestTombstoneDeps,
  paths: string[],
): Promise<MirrorOutcome> {
  return combineKeyed(await tombstoneTestFilesByKey(deps, paths));
}

/** {@link tombstoneTestFiles}, one outcome per `test:<path>`. */
export async function tombstoneTestFilesByKey(
  deps: TestTombstoneDeps,
  paths: readonly string[],
): Promise<KeyedOutcome[]> {
  const tally: KeyedOutcome[] = [];

  try {
    for (const path of paths) {
      const key = `test:${path}`;

      await withTestFileWrite(deps, key, (locked, beforePush) =>
        tombstoneTestFile(locked, key, tally, beforePush),
      );
    }
  } finally {
    if (combineKeyed(tally).items > 0) {
      await sweepOrOwe(deps);
    }
  }

  return tally;
}

/** A failed sweep leaves the tombstoned facts standing, so it is recorded as owed before it fails the mirror; the code mirror's tombstones sweep through it too. */
export async function sweepOrOwe(
  deps: Pick<TestTombstoneDeps, "sweepMissing" | "owedSweep">,
): Promise<void> {
  try {
    await deps.sweepMissing();
  } catch (failure) {
    await deps.owedSweep?.owe();
    throw failure;
  }
}

/** The file's pushes are counted into the tally before any ledger write, so a run that stops on a later write still sweeps what landed. */
async function tombstoneTestFile(
  deps: TestTombstoneDeps,
  key: string,
  tally: KeyedOutcome[],
  beforePush?: Check,
): Promise<void> {
  const pending = await deps.ledger.pushedFor(pendingKeyOf(key));
  const ids = [
    ...new Set([...(await deps.ledger.pushedFor(key)), key, ...pending]),
  ];
  const { outcome, failedIds } = await pushItemsNamingFailed(
    deps,
    ids.map(tombstone),
  );

  tally.push({
    key,
    outcome: await withEdgesCleared(deps, key, outcome, beforePush),
  });
  await settleTombstones(deps, key, failedIds, pending);
}

/** With the edge route on, a deleted test file's edge sets are deleted, so its covers leave the graph with its items; each delete passes the file's write lock first, as each write does. */
async function withEdgesCleared(
  deps: TestTombstoneDeps,
  key: string,
  outcome: MirrorOutcome,
  beforePush?: Check,
): Promise<MirrorOutcome> {
  return deps.edges
    ? combineOutcomes(
        outcome,
        await writeEdgeSets(
          deps.edges,
          deps.ledger,
          { key, plan: NO_EDGE_PLAN },
          beforePush,
        ),
      )
    : outcome;
}

/** The pending key is written before the row is cleared, so a failed write never loses a tombstone still owed; a file with none pending and none failed gets no pending row. */
async function settleTombstones(
  deps: TestTombstoneDeps,
  key: string,
  failedIds: string[],
  pending: string[],
): Promise<void> {
  if (failedIds.length > 0 || pending.length > 0) {
    await deps.ledger.record(pendingKeyOf(key), failedIds);
  }
  await deps.ledger.record(key, []);
}
