import type { IngestDeltaDeps } from "./ingest-delta-deps.js";
import { errorMessage } from "@re-cinq/lore-shared";
import { mirrorQuietly } from "../../../work/utopia/mirror-quietly.js";
import {
  queueMirror,
  queuedMirrorsDone,
} from "../../../work/utopia/mirror-queue.js";
import { tombstonesAtHead } from "../../../work/utopia/head-guard.js";
import { reportRunCommitOf } from "../../../work/utopia/test-coverage/mirror-coverage.js";

/** The part of a default-branch test-report delta the Utopia mirror reads. */
export interface ReportDelta {
  commit: string;
  report?: unknown;
  deleted?: string[];
  /** The deleted paths the ledger prune found, each tombstoned on its own once the default branch's head lacks it; one the head holds again right after is left to the next default-branch test report that runs it, which pushes its tests again. */
  guarded?: string[];
  /** The part of a report too large for one request; absent = 1 of 1. */
  seq?: number;
  total?: number;
}

/** After the graph has a default-branch test report (or straight away, with no graph), Utopia gets its tests at the commit they ran at and loses its deleted test files (see {@link mirrorQuietly}), behind the request: CI is answered once the report is projected and saved and the repo's queue has room, and the repo's parts mirror one at a time in the order they came (see {@link queueMirror}). */
export function mirrorReportDelta(
  deps: IngestDeltaDeps,
  repo: string,
  delta: ReportDelta,
): Promise<void> {
  const arrivedAt = Date.now();
  const room = queueMirror(repo, () => mirrorNow(deps, repo, delta, arrivedAt));

  return deletesTests(delta) ? queuedMirrorsDone(repo) : room;
}

/** A chunk that takes test files away is answered only once it is mirrored, as before the queue: CI's pointer moves past the deletion with the answer, so a lore-api that stopped before the tombstones would leave the files in Utopia for good. */
function deletesTests({ deleted = [], guarded = [] }: ReportDelta): boolean {
  return deleted.length + guarded.length > 0;
}

async function mirrorNow(
  deps: IngestDeltaDeps,
  repo: string,
  delta: ReportDelta,
  arrivedAt: number,
): Promise<void> {
  const { report } = delta;
  const commit = ranAt(report, delta.commit);
  const part = partOf(delta);

  const mirrored = { report, commit, arrivedAt, ...(part ? { part } : {}) };

  if (report !== undefined || part) {
    await timedMirror(repo, commit, delta, () =>
      deps.mirrorReport(repo, mirrored),
    );
  }

  await tombstoneTestFiles(deps, repo, delta);
}

/** A chunk of a test report logs one line, mirrored or not: a mirror that succeeded was otherwise silent, so a slow or failing upload could not say which chunk it was at. */
async function timedMirror(
  repo: string,
  commit: string,
  delta: ReportDelta,
  mirror: () => Promise<void>,
): Promise<void> {
  const started = Date.now();
  const spent: Spent = { ms: 0, failed: false, failure: undefined };

  await mirrorQuietly(repo, `test report at ${commit}`, () =>
    Promise.resolve()
      .then(mirror)
      .catch((error: unknown) => {
        spent.failed = true;
        spent.failure = error;
        throw error;
      }),
  );
  spent.ms = Date.now() - started;
  console.log(chunkLine(repo, commit, delta, spent));
}

/** How long the mirror took, and whether it threw and with what: a mirror may throw nothing at all. */
interface Spent {
  ms: number;
  failed: boolean;
  failure: unknown;
}

function chunkLine(
  repo: string,
  commit: string,
  { seq = 1, total = 1, report }: ReportDelta,
  spent: Spent,
): string {
  const seconds = Math.round(spent.ms / 1000);
  const outcome = !spent.failed
    ? `mirrored in ${seconds}s`
    : `mirror failed after ${seconds}s: ${errorMessage(spent.failure)}`;

  return `[ingest-delta] test-report ${repo}@${commit.slice(0, 9)} chunk ${seq}/${total}: ${testsIn(report)} tests, ${outcome}`;
}

function testsIn(report: unknown): number {
  const tests = (report as { tests?: unknown } | null | undefined)?.tests;

  return Array.isArray(tests) ? tests.length : 0;
}

/** The named test files go together, and each one the ledger prune found on its own, guarded by the head. */
async function tombstoneTestFiles(
  deps: IngestDeltaDeps,
  repo: string,
  { deleted = [], guarded = [] }: ReportDelta,
): Promise<void> {
  const named = deleted.filter((path) => !guarded.includes(path));

  if (named.length > 0) {
    await mirrorQuietly(repo, named.join(", "), () =>
      deps.unmirrorTests(repo, named),
    );
  }
  await tombstonesAtHead(deps, repo, guarded.map(guardedTest(deps, repo)));
}

function guardedTest(deps: IngestDeltaDeps, repo: string) {
  return (path: string) => ({
    path,
    tombstone: () => deps.unmirrorTests(repo, [path]),
  });
}

/** A part of a report sent in several, so the mirror publishes its coverage commit only after the last one; none for a report sent whole. */
function partOf({ seq, total }: ReportDelta) {
  return total !== undefined && total > 1
    ? { seq: seq ?? 1, total }
    : undefined;
}

/** The commit whose line numbers the report's coverage uses: the one the report names, which can differ from the delta's when it carries no execution evidence, else the delta's. */
function ranAt(report: unknown, deltaCommit: string): string {
  return reportRunCommitOf(report) ?? deltaCommit;
}
