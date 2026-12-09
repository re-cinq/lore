// Mirrors the parts of test reports lore-api owes Utopia, behind CI's answer: one at a time per repo in the order they came, a part that failed for a reason that passes sent again with a growing wait, and a report whose tombstones left a sweep owed published once the sweep landed. Every pass reads the table anew, so a restart of lore-api or of Utopia loses nothing.

import type { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { errorMessage } from "@re-cinq/lore-shared";
import {
  observeCoverageOwed,
  recordCoverageMirrorRetry,
  recordUtopiaMirrorFailure,
} from "@re-cinq/lore-shared/otel/metrics.js";
import {
  claimOwedPart,
  owedByRepo,
  owesParts,
  partDone,
  partOwedAgain,
  type OwedPart,
} from "../../../outbound/utopia/coverage-mirror-parts.js";
import {
  coverageLedger,
  sealedReports,
  type SealedReport,
} from "../../../outbound/utopia/coverage-baseline.js";
import { reposOwingSweep } from "../../../outbound/utopia/pushed-items.js";
import {
  failureClass,
  owedAgain,
  PART_OWED_FOR_MS,
  retryWaitSeconds,
} from "./part-retry.js";
import {
  isLeaseLost,
  heldLease,
  LandedParts,
  PART_LEASE_SECONDS,
  type Fence,
} from "./part-lease.js";

export const COVERAGE_MIRROR_INTERVAL_MS = 10_000;

/** What the worker does with a part and a repo, as seams its tests replace. */
export interface CoverageMirrorSeams {
  /** Mirrors one part: its report, then its deleted test files, passing the fence before each write; throws when the report's push failed, or the fence once another worker holds the part. */
  mirror(part: OwedPart, fence: Fence): Promise<void>;
  /** Runs the sweep the repo owes, and forgets it once it landed. */
  paySweep(repo: string): Promise<void>;
  /** Withdraws the report of a part given up before it was sent again. */
  withdraw(part: OwedPart): Promise<void>;
  now(): number;
}

/** One pass: every due part, then the owed sweeps and sealed reports of the repos that owe no part. Never two passes at once in one process; another pod's pass takes other repos, or none. */
export async function coverageMirrorPass(
  pool: Pool,
  seams: CoverageMirrorSeams,
  sweeps: SweepBackoff = new SweepBackoff(),
  landed: LandedParts = new LandedParts(),
): Promise<void> {
  await drainOwedParts(pool, seams, randomUUID(), landed);
  await settleOwedSweeps(pool, seams, sweeps);
}

/** Mirrors due parts until none is left; a part that fails is taken again only on a later pass, once its wait ran out. */
export async function drainOwedParts(
  pool: Pool,
  seams: CoverageMirrorSeams,
  lease: string = randomUUID(),
  landed: LandedParts = new LandedParts(),
): Promise<void> {
  let part = await claimOwedPart(pool, lease, PART_LEASE_SECONDS);

  while (part) {
    await attemptPart(pool, seams, part, landed);
    part = await claimOwedPart(pool, lease, PART_LEASE_SECONDS);
  }
}

/** A part this process mirrored before is only deleted. A part taken again a day after CI sent it is given up before it is sent: its report is withdrawn. A withdrawal that fails leaves the part leased, taken again once the lease ran out, and the pass goes on with the other repos. */
async function attemptPart(
  pool: Pool,
  seams: CoverageMirrorSeams,
  part: OwedPart,
  landed: LandedParts,
): Promise<void> {
  if (landed.has(part)) {
    await mirroredPartDone(pool, part, landed);

    return;
  }

  if (part.attempts > 1 && seams.now() - part.arrivedAt >= PART_OWED_FOR_MS) {
    await giveUpOld(pool, seams, part);

    return;
  }
  await sendPart(pool, seams, part, landed);
}

async function giveUpOld(
  pool: Pool,
  seams: CoverageMirrorSeams,
  part: OwedPart,
): Promise<void> {
  try {
    await seams.withdraw(part);
  } catch (failure) {
    console.warn(
      `[utopia-mirror] ${partLabel(part)}: report not withdrawn, trying again once the lease ran out: ${errorMessage(failure)}`,
    );

    return;
  }
  await givenUp(pool, part, new Error("still owed a day after CI sent it"));
}

/** A worker that lost the part's lease while sending it stops at the next write and leaves the part to the worker that holds it. */
async function sendPart(
  pool: Pool,
  seams: CoverageMirrorSeams,
  part: OwedPart,
  landed: LandedParts,
): Promise<void> {
  const lease = heldLease(pool, part, seams, warnLease(part));

  try {
    await seams.mirror(part, lease.fence);
  } catch (failure) {
    await sendFailed(pool, seams, part, failure);

    return;
  } finally {
    lease.stop();
  }
  await mirroredPartDone(pool, part, landed);
}

/** A part another worker took is that worker's: this one neither retries nor gives it up. */
async function sendFailed(
  pool: Pool,
  seams: CoverageMirrorSeams,
  part: OwedPart,
  failure: unknown,
): Promise<void> {
  if (!isLeaseLost(failure)) {
    await partFailed(pool, seams, part, failure);

    return;
  }
  console.warn(
    `[utopia-mirror] ${partLabel(part)}: another worker took the part, stopped sending it`,
  );
}

/** A part that landed but could not be deleted stays leased and is remembered, so this process only deletes it once the lease ran out; another process sends it again, which Utopia takes as the same items. It is not counted as a failed send. */
async function mirroredPartDone(
  pool: Pool,
  part: OwedPart,
  landed: LandedParts,
): Promise<void> {
  try {
    await partDone(pool, part);
    landed.delete(part);
  } catch (failure) {
    landed.add(part);
    console.warn(
      `[utopia-mirror] ${partLabel(part)}: mirrored, but not deleted; deleting it once the lease ran out: ${errorMessage(failure)}`,
    );
  }
}

/** A part that can still land waits its turn again at the head of its repo's line; any other is given up, its report withdrawn by the mirror. */
async function partFailed(
  pool: Pool,
  seams: CoverageMirrorSeams,
  part: OwedPart,
  failure: unknown,
): Promise<void> {
  if (!owedAgain(failure, part.arrivedAt, seams.now())) {
    await givenUp(pool, part, failure);

    return;
  }
  const waitSeconds = retryWaitSeconds(part.attempts);
  const reason = errorMessage(failure);

  console.warn(
    `[utopia-mirror] ${partLabel(part)}: sending it again in ${waitSeconds} s: ${reason}`,
  );
  recordCoverageMirrorRetry(part.repo, failureClass(failure));
  await partOwedAgain(pool, part, { waitSeconds, error: reason });
}

async function givenUp(
  pool: Pool,
  part: OwedPart,
  failure: unknown,
): Promise<void> {
  console.error(
    `[utopia-mirror] ${partLabel(part)}: given up after ${part.attempts} sends: ${errorMessage(failure)}`,
  );
  recordUtopiaMirrorFailure(part.repo);
  await partDone(pool, part);
}

function partLabel({ repo, delta }: OwedPart): string {
  return `${repo} test report at ${delta.commit} part ${delta.seq ?? 1}/${delta.total ?? 1}`;
}

function warnLease(part: OwedPart): (failure: unknown) => void {
  return (failure) =>
    console.warn(
      `[utopia-mirror] ${partLabel(part)}: ${isLeaseLost(failure) ? "lease lost to another worker, its next write stops" : "lease not renewed"}: ${errorMessage(failure)}`,
    );
}

/** When each repo's owed sweep may be tried again after it failed: a sweep under a busy Utopia can take minutes, so it is not run on every pass. */
export class SweepBackoff {
  private readonly failed = new Map<string, { times: number; at: number }>();

  due(repo: string, now: number): boolean {
    const last = this.failed.get(repo.toLowerCase());

    return !last || now >= last.at + retryWaitSeconds(last.times) * 1000;
  }

  failedAt(repo: string, now: number): void {
    const key = repo.toLowerCase();
    const times = (this.failed.get(key)?.times ?? 0) + 1;

    this.failed.set(key, { times, at: now });
  }

  landed(repo: string): void {
    this.failed.delete(repo.toLowerCase());
  }
}

/** Every repo that owes a sweep or holds a sealed report: once it owes no part, the sweep is paid and its sealed reports are published. */
export async function settleOwedSweeps(
  pool: Pool,
  seams: CoverageMirrorSeams,
  sweeps: SweepBackoff,
): Promise<void> {
  const sealed = await sealedReports(pool);
  const owing = await reposOwingSweep(pool);

  for (const repo of distinctRepos([...owing, ...sealed.map((r) => r.repo)])) {
    const ready =
      sweeps.due(repo, seams.now()) && !(await owesParts(pool, repo));

    if (ready) {
      await settleRepo(pool, seams, sweeps, {
        repo,
        reports: sealed.filter((r) => sameRepo(r.repo, repo)),
      });
    }
  }
}

function distinctRepos(repos: string[]): string[] {
  return repos.filter(
    (repo, at) => repos.findIndex((each) => sameRepo(each, repo)) === at,
  );
}

function sameRepo(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

async function settleRepo(
  pool: Pool,
  seams: CoverageMirrorSeams,
  sweeps: SweepBackoff,
  { repo, reports }: { repo: string; reports: SealedReport[] },
): Promise<void> {
  try {
    await seams.paySweep(repo);
  } catch (failure) {
    sweeps.failedAt(repo, seams.now());
    console.warn(
      `[utopia-mirror] ${repo}: the owed sweep failed, trying it later: ${errorMessage(failure)}`,
    );

    return;
  }
  sweeps.landed(repo);

  for (const report of reports) {
    await finishSealed(pool, repo, report);
  }
}

/** One sealed report that cannot be finished stays sealed for the next pass; the repo's other sealed reports are finished all the same. The report is finished by its commit and upload, so it never finishes or clears another upload's pending report of the same commit. */
async function finishSealed(
  pool: Pool,
  repo: string,
  { commit, upload }: SealedReport,
): Promise<void> {
  try {
    await coverageLedger(pool, repo, commit, { upload, exact: true }).finish();
  } catch (failure) {
    console.warn(
      `[utopia-mirror] ${repo}: sealed report at ${commit} not published, trying it on the next pass: ${errorMessage(failure)}`,
    );
  }
}

/** Runs a pass every {@link COVERAGE_MIRROR_INTERVAL_MS}, never two at once, while the pool is there; returns the stop function. */
export function startCoverageMirrorWorker(
  getPool: () => Pool | null,
  seams: CoverageMirrorSeams,
): () => void {
  const timer = setInterval(
    singleFlightPass(getPool, seams),
    COVERAGE_MIRROR_INTERVAL_MS,
  );

  timer.unref();
  observeCoverageOwed(async () => owedOf(getPool()));

  return () => clearInterval(timer);
}

function singleFlightPass(
  getPool: () => Pool | null,
  seams: CoverageMirrorSeams,
): () => void {
  const sweeps = new SweepBackoff();
  const landed = new LandedParts();
  let running = false;

  return () => {
    const pool = getPool();

    if (!pool || running) {
      return;
    }
    running = true;
    coverageMirrorPass(pool, seams, sweeps, landed)
      .catch(warnPassFailed)
      .finally(() => {
        running = false;
      });
  };
}

function owedOf(pool: Pool | null) {
  return pool ? owedByRepo(pool) : Promise.resolve([]);
}

function warnPassFailed(failure: unknown): void {
  console.warn(
    `[utopia-mirror] coverage pass failed: ${errorMessage(failure)}`,
  );
}
