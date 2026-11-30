// Weekly sweep: a merged fix PR that touches files of a change merged within the 14 days before it is rework after merge; each such fix is counted once on `lore_rework_after_merge_total`.
import { recordReworkAfterMerge } from "@re-cinq/lore-shared/otel/metrics.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";

const DAY_MS = 86_400_000;
const SWEEP_DAYS = 7;
const LOOKBACK_DAYS = 14;

export interface ReworkAfterMergeTickDeps {
  repos(): Promise<string[]>;
  listMergedSince(repo: string, since: string): Promise<PullRef[]>;
  listFiles(repo: string, prNumber: number): Promise<string[]>;
  now(): Date;
}

/** Counts rework fixes in every repository first and records them only once all reads succeeded, so a failed sweep records nothing. */
export async function reworkAfterMergeTick(
  deps: ReworkAfterMergeTickDeps,
): Promise<string> {
  const now = deps.now().getTime();
  const since = new Date(
    now - (SWEEP_DAYS + LOOKBACK_DAYS) * DAY_MS,
  ).toISOString();
  const sweepStart = now - SWEEP_DAYS * DAY_MS;
  const cached = { ...deps, listFiles: filesOncePerPull(deps) };
  const counts = new Map<string, number>();

  for (const repo of await deps.repos()) {
    counts.set(repo, await countRepoReworks(repo, since, sweepStart, cached));
  }
  counts.forEach(recordReworks);

  return `rework-after-merge: ${sum(counts)} fix(es) recorded`;
}

function recordReworks(count: number, repo: string): void {
  for (let i = 0; i < count; i += 1) {
    recordReworkAfterMerge(repo);
  }
}

function sum(counts: Map<string, number>): number {
  return [...counts.values()].reduce((total, count) => total + count, 0);
}

/** One file listing per pull request per sweep: a prior change shared by many fixes costs one GitHub call, not one per fix. */
function filesOncePerPull(
  deps: ReworkAfterMergeTickDeps,
): ReworkAfterMergeTickDeps["listFiles"] {
  const listings = new Map<string, Promise<string[]>>();

  return (repo, prNumber) => {
    const key = `${repo}#${prNumber}`;
    const listing = listings.get(key) ?? deps.listFiles(repo, prNumber);

    listings.set(key, listing);

    return listing;
  };
}

async function countRepoReworks(
  repo: string,
  since: string,
  sweepStart: number,
  deps: ReworkAfterMergeTickDeps,
): Promise<number> {
  const merged = (await deps.listMergedSince(repo, since)).filter(
    (pull) => pull.mergedAt !== undefined,
  );
  let reworks = 0;

  for (const fix of merged.filter((pull) => isRecentFix(pull, sweepStart))) {
    if (await reworksPrior(repo, fix, merged, deps)) {
      reworks += 1;
    }
  }

  return reworks;
}

function isRecentFix(pull: PullRef, sweepStart: number): boolean {
  return isFix(pull) && Date.parse(pull.mergedAt ?? "") >= sweepStart;
}

function isFix(pull: PullRef): boolean {
  return (
    /^fix\b/i.test(pull.title) ||
    pull.branch.startsWith("fix/") ||
    pull.labels.some((label) => label === "fix" || label === "bug")
  );
}

async function reworksPrior(
  repo: string,
  fix: PullRef,
  merged: PullRef[],
  deps: ReworkAfterMergeTickDeps,
): Promise<boolean> {
  const priors = priorPulls(fix, merged);

  if (priors.length === 0) {
    return false;
  }
  const fixFiles = new Set(await deps.listFiles(repo, fix.number));

  for (const prior of priors) {
    const files = await deps.listFiles(repo, prior.number);

    if (files.some((file) => fixFiles.has(file))) {
      return true;
    }
  }

  return false;
}

function priorPulls(fix: PullRef, merged: PullRef[]): PullRef[] {
  const fixAt = Date.parse(fix.mergedAt ?? "");

  return merged.filter((pull) => {
    const age = fixAt - Date.parse(pull.mergedAt ?? "");

    return (
      pull.number !== fix.number && age >= 0 && age <= LOOKBACK_DAYS * DAY_MS
    );
  });
}
