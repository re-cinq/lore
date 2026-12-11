import type { IngestDeltaDeps } from "./ingest-delta-deps.js";
import { errorMessage } from "@re-cinq/lore-shared";
import { tombstoneAtHead } from "../../../work/utopia/head-guard.js";
import { ledgerVanishedFrom } from "./ingest-ledger-prune.js";
import { passesLater } from "../../../work/utopia/test-coverage/part-retry.js";
import { reportRunCommitOf } from "../../../work/utopia/test-coverage/mirror-coverage.js";
import type { Pool } from "pg";
import type {
  OwedDelta,
  OwedPart,
} from "../../../outbound/utopia/coverage-mirror-parts.js";
import { coverageLedger } from "../../../outbound/utopia/coverage-baseline.js";
import {
  NO_FENCE,
  isFenceFailure,
  watchedFence,
  type Fence,
} from "../../../work/utopia/test-coverage/part-lease.js";

/** The part of a default-branch test-report delta the Utopia mirror reads. */
export type ReportDelta = OwedDelta;

/** After the graph has a default-branch test report (or straight away, with no graph), the part is kept as owed to Utopia and CI is answered: the coverage mirror worker sends it, its tests at the commit they ran at and its deleted test files' tombstones, one part at a time per repo in the order they came, whatever Utopia or lore-api do meanwhile. */
export async function mirrorReportDelta(
  deps: IngestDeltaDeps,
  repo: string,
  delta: ReportDelta,
): Promise<void> {
  await deps.oweReportPart(repo, owedOf(delta));
}

/** What a part keeps of the delta: CI's doc files and lists stay with the route. */
const OWED_FIELDS = [
  "commit",
  "report",
  "deleted",
  "guarded",
  "tree",
  "seq",
  "total",
  "upload",
  "receivedAt",
] as const satisfies ReadonlyArray<keyof OwedDelta>;

function owedOf(delta: ReportDelta): OwedDelta {
  return Object.fromEntries(
    OWED_FIELDS.map((field) => [field, delta[field]]),
  ) as unknown as OwedDelta;
}

/** Mirrors one owed part: its report, then its deleted test files, whose tombstones run whatever the report's push did. A report's push that failed throws, and so does a tombstone that neither landed nor was recorded as pending in the ledger, so the part stays owed until both landed; the report's failure is the one thrown when both failed. The fence is passed before the report's writes and before the tombstones, and its first failure stops both: once another worker holds the part, or its lease could not be confirmed, neither runs, and that failure is the one thrown. */
export async function mirrorOwedPart(
  deps: IngestDeltaDeps,
  { repo, delta, arrivedAt }: Pick<OwedPart, "repo" | "delta" | "arrivedAt">,
  fence?: Fence,
): Promise<void> {
  const sendFence = watchedFence(fence ?? NO_FENCE);
  const sent = given({ fence: fence && sendFence });
  const report = await failureOf(() =>
    mirrorReportOf(deps, repo, delta, { arrivedAt, ...sent }),
  );
  const tombstones = await failureOf(() =>
    tombstoneTestFiles(fenced(deps, sendFence), repo, delta),
  );

  throwFirst(
    [tombstones, report].find(fenceFailed) ?? sentAgainFor(report, tombstones),
  );
}

/** The report's failure, unless no later send gets past it while one gets past the tombstones': then theirs, so the part is sent again rather than given up with its tombstones still owed. The report's failure is logged with its chunk either way. */
function sentAgainFor(
  report: { thrown: unknown } | null,
  tombstones: { thrown: unknown } | null,
): { thrown: unknown } | null {
  return onlyTombstonesPass(report, tombstones)
    ? tombstones
    : (report ?? tombstones);
}

function onlyTombstonesPass(
  report: { thrown: unknown } | null,
  tombstones: { thrown: unknown } | null,
): boolean {
  return (
    Boolean(report && tombstones) &&
    !passesLater(report!.thrown) &&
    passesLater(tombstones!.thrown)
  );
}

/** What the step threw, null when it did not. */
async function failureOf(
  step: () => Promise<void>,
): Promise<{ thrown: unknown } | null> {
  try {
    await step();

    return null;
  } catch (thrown) {
    return { thrown };
  }
}

function fenceFailed(failure: { thrown: unknown } | null): boolean {
  return failure !== null && isFenceFailure(failure.thrown);
}

function throwFirst(failure: { thrown: unknown } | null | undefined): void {
  if (failure) {
    throw failure.thrown;
  }
}

/** A part given up before it was sent again withdraws its report: nothing is published until a report is mirrored whole. A part with no report has none to withdraw. */
export async function withdrawOwedPart(
  pool: Pool,
  { repo, delta }: Pick<OwedPart, "repo" | "delta">,
): Promise<void> {
  if (delta.report !== undefined) {
    await coverageLedger(pool, repo, ranAt(delta.report, delta.commit), {
      upload: delta.upload || undefined,
    }).forget();
  }
}

async function mirrorReportOf(
  deps: IngestDeltaDeps,
  repo: string,
  delta: ReportDelta,
  { arrivedAt, fence }: { arrivedAt: number; fence?: Fence },
): Promise<void> {
  const { report } = delta;
  const commit = ranAt(report, delta.commit);
  const mirrored = {
    report,
    commit,
    arrivedAt,
    ...given(extrasOf(delta, fence)),
  };

  if (report !== undefined || partOf(delta)) {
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

/** The named test files go together, then each one the ledger prune found on its own, guarded by the head: the ones the route found (`guarded`, from a part kept before the tree was), then those the ledger holds now that the part's tree leaves out. Every tombstone is tried; after them the first failure a later send can get past is thrown, else the first, so one that can pass is never given up behind one that cannot; a failed fence is thrown at once. */
async function tombstoneTestFiles(
  deps: IngestDeltaDeps,
  repo: string,
  delta: ReportDelta,
): Promise<void> {
  const { deleted = [], guarded = [] } = delta;
  const named = deleted.filter((path) => !guarded.includes(path));
  const failures: { thrown: unknown }[] = [];
  const attempt = (tombstone: () => Promise<void>) =>
    triedOn(failures, tombstone);

  if (named.length > 0) {
    await attempt(() => deps.unmirrorTests(repo, named));
  }

  for (const path of await headGuarded(deps, repo, delta, failures)) {
    await attempt(() =>
      tombstoneAtHead(deps, repo, guardedTest(deps, repo)(path)),
    );
  }

  throwFirst(passingOrFirst(failures));
}

/** The first failure a later send can get past, else the first. */
function passingOrFirst(
  failures: { thrown: unknown }[],
): { thrown: unknown } | undefined {
  return failures.find((failure) => passesLater(failure.thrown)) ?? failures[0];
}

/** The route's guarded paths, then the test files the ledger holds now that the part's tree leaves out, each once. A ledger read that fails is kept among the failures, so the guarded paths are still tombstoned and the part stays owed. */
async function headGuarded(
  deps: IngestDeltaDeps,
  repo: string,
  { deleted, guarded = [], tree }: ReportDelta,
  failures: { thrown: unknown }[],
): Promise<string[]> {
  const vanished: string[] = [];
  const read = tree
    ? await failureOf(async () => {
        vanished.push(
          ...(await ledgerVanishedFrom(deps, repo, { tree, deleted })),
        );
      })
    : undefined;

  failures.push(...(read ? [read] : []));

  return [...new Set([...guarded, ...vanished])];
}

/** Runs the tombstone and keeps its failure; a failed fence is thrown at once. */
async function triedOn(
  failures: { thrown: unknown }[],
  tombstone: () => Promise<void>,
): Promise<void> {
  const failure = await failureOf(tombstone);

  if (fenceFailed(failure)) {
    throwFirst(failure);
  }

  if (failure) {
    failures.push(failure);
  }
}

function guardedTest(deps: IngestDeltaDeps, repo: string) {
  return (path: string) => ({
    path,
    tombstone: () => deps.unmirrorTests(repo, [path]),
  });
}

/** Each tombstone passes the fence before it is posted, so a worker that lost the part posts no further one. */
function fenced(deps: IngestDeltaDeps, fence: Fence): IngestDeltaDeps {
  return {
    ...deps,
    unmirrorTests: async (repo, paths) => {
      await fence();
      await deps.unmirrorTests(repo, paths);
    },
  };
}

/** The entries that are set, so the mirror is handed no key it was not given. */
function given<T extends object>(entries: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(entries).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

/** The part, fence and upload of a send, each only when it is set; an upload of '' is a runner's that sent none. */
function extrasOf(delta: ReportDelta, fence: Fence | undefined) {
  return { part: partOf(delta), fence, upload: delta.upload || undefined };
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
