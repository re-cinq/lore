import type { IngestDeltaDeps } from "./ingest-delta-deps.js";
import { errorMessage } from "@re-cinq/lore-shared";
import { mirrorQuietly } from "../../../work/utopia/mirror-quietly.js";
import { tombstonesAtHead } from "../../../work/utopia/head-guard.js";
import { reportRunCommitOf } from "../../../work/utopia/test-coverage/mirror-coverage.js";
import type { Pool } from "pg";
import type {
  OwedDelta,
  OwedPart,
} from "../../../outbound/utopia/coverage-mirror-parts.js";
import { coverageLedger } from "../../../outbound/utopia/coverage-baseline.js";

/** The part of a default-branch test-report delta the Utopia mirror reads. */
export type ReportDelta = OwedDelta;

/** After the graph has a default-branch test report (or straight away, with no graph), the part is kept as owed to Utopia and CI is answered: the coverage mirror worker sends it, its tests at the commit they ran at and its deleted test files' tombstones, one part at a time per repo in the order they came, whatever Utopia or lore-api do meanwhile. */
export async function mirrorReportDelta(
  deps: IngestDeltaDeps,
  repo: string,
  { commit, report, deleted, guarded, seq, total }: ReportDelta,
): Promise<void> {
  await deps.oweReportPart(repo, {
    commit,
    report,
    deleted,
    guarded,
    seq,
    total,
  });
}

/** Mirrors one owed part: its report, then its deleted test files, whose tombstones run whatever the report's push did, since one that fails stays pending in the ledger for the next deletion of the path. A report's push that failed throws, so the part stays owed. */
export async function mirrorOwedPart(
  deps: IngestDeltaDeps,
  { repo, delta, arrivedAt }: Pick<OwedPart, "repo" | "delta" | "arrivedAt">,
): Promise<void> {
  try {
    await mirrorReportOf(deps, repo, delta, arrivedAt);
  } finally {
    await tombstoneTestFiles(deps, repo, delta);
  }
}

/** A part given up before it was sent again withdraws its report: nothing is published until a report is mirrored whole. A part with no report has none to withdraw. */
export async function withdrawOwedPart(
  pool: Pool,
  { repo, delta }: Pick<OwedPart, "repo" | "delta">,
): Promise<void> {
  if (delta.report !== undefined) {
    await coverageLedger(
      pool,
      repo,
      ranAt(delta.report, delta.commit),
    ).forget();
  }
}

async function mirrorReportOf(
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
}

/** A chunk of a test report logs one line per send, mirrored or not, so a slow or failing upload says which chunk it is at. */
async function timedMirror(
  repo: string,
  commit: string,
  delta: ReportDelta,
  mirror: () => Promise<void>,
): Promise<void> {
  const started = Date.now();

  try {
    await Promise.resolve().then(mirror);
    console.log(chunkLine(repo, commit, delta, sentFor(started)));
  } catch (failure) {
    console.log(chunkLine(repo, commit, delta, sentFor(started, failure)));
    throw failure;
  }
}

/** How long the send took, and with what it failed, if it did: a send may throw nothing at all. */
interface Spent {
  ms: number;
  failure?: { reason: unknown };
}

function sentFor(started: number, ...failure: unknown[]): Spent {
  const ms = Date.now() - started;

  return failure.length > 0 ? { ms, failure: { reason: failure[0] } } : { ms };
}

function chunkLine(
  repo: string,
  commit: string,
  { seq = 1, total = 1, report }: ReportDelta,
  spent: Spent,
): string {
  const seconds = Math.round(spent.ms / 1000);
  const outcome = spent.failure
    ? `mirror failed after ${seconds}s: ${errorMessage(spent.failure.reason)}`
    : `mirrored in ${seconds}s`;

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
