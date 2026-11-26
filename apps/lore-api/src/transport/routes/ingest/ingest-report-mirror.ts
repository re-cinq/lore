import type { IngestDeltaDeps } from "./ingest-delta-deps.js";
import { mirrorQuietly } from "../../../work/utopia/mirror-quietly.js";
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

/** After the graph has a default-branch test report (or straight away, with no graph), Utopia gets its tests at the commit they ran at and loses its deleted test files (see {@link mirrorQuietly}). */
export async function mirrorReportDelta(
  deps: IngestDeltaDeps,
  repo: string,
  delta: ReportDelta,
): Promise<void> {
  const { report } = delta;
  const commit = ranAt(report, delta.commit);
  const part = partOf(delta);

  if (report !== undefined || part) {
    await mirrorQuietly(repo, `test report at ${commit}`, () =>
      deps.mirrorReport(repo, { report, commit, ...(part ? { part } : {}) }),
    );
  }

  await tombstoneTestFiles(deps, repo, delta);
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
