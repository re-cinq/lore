// Starts the auto-merge loop (specs/protected-branch-merge): one run per open pull request code review has passed, in every repository whose loop is on.
import { mergeCandidate } from "@re-cinq/lore-shared/loops/merge-candidate.js";
import { autoMergeEnabled } from "@re-cinq/lore-shared/loops/loop-enabled.js";
import type { OnboardedRepoSettings } from "@re-cinq/lore-shared/project/settings/settings-port.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";

/** The onboarded repositories whose auto-merge loop is switched on and not paused: the tick looks at no other. */
export function enabledMergeRepos(
  rows: readonly OnboardedRepoSettings[],
): string[] {
  return rows
    .filter((row) => autoMergeEnabled(row.settings))
    .map((row) => row.full_name);
}

/** Starts per repository per tick: a burst of reviewed pull requests reaches the floor over a few ticks rather than all at once. */
export const STARTS_PER_REPO = 3;

/** How long after an attempt failed for a reason outside the pull request the tick waits before trying again on the same head. A standing outside failure, such as a permission the GitHub App still lacks, then costs one run per pull request per hour instead of one per 5-minute tick. */
export const RETRY_AFTER_MS = 60 * 60_000;

/** A settled auto-merge run, as far as the tick needs it. */
export interface SettledRun {
  id: string;
  finishedAt: string;
}

export interface WorkedPulls {
  /** The pull request URLs an auto-merge run is open for. */
  open: ReadonlySet<string>;
  /** The newest settled run on each head commit a run was started on, by `headKey`. */
  settled: ReadonlyMap<string, SettledRun>;
}

export interface AutoMergeTickDeps {
  /** The onboarded repositories whose auto-merge loop is on. */
  repos(): Promise<string[]>;
  openPulls(repo: string): Promise<PullRef[]>;
  /** Lore's review stands approved on the pull request's head. */
  reviewPassed(repo: string, pull: PullRef): Promise<boolean>;
  workedPulls(repo: string): Promise<WorkedPulls>;
  /** The run's approval failed for a reason outside its pull request: nothing a push to it would change. */
  failedOutside(run: SettledRun): Promise<boolean>;
  now(): number;
  start(repo: string, pull: PullRef): Promise<void>;
}

export async function autoMergeTick(deps: AutoMergeTickDeps): Promise<string> {
  const repos = await deps.repos();
  const started = await Promise.all(
    repos.map((repo) => startForRepo(deps, repo)),
  );
  const total = started.reduce((sum, count) => sum + count, 0);

  return `auto-merge-tick: ${repos.length} repo(s), started ${total} run(s)`;
}

async function startForRepo(
  deps: AutoMergeTickDeps,
  repo: string,
): Promise<number> {
  const [pulls, worked] = await Promise.all([
    deps.openPulls(repo),
    deps.workedPulls(repo),
  ]);
  const mergeable = pulls.filter((pull) => mergeCandidate(pull, repo));
  const free = await keep(mergeable, (pull) => takeable(deps, pull, worked));
  const passed = await keep(free, (pull) => deps.reviewPassed(repo, pull));
  const due = passed.slice(0, STARTS_PER_REPO);

  for (const pull of due) {
    await deps.start(repo, pull);
  }

  return due.length;
}

/** No run is working the pull request, and none settled on this head unless it is due again: an armed or parked pull request is taken again only once someone pushes to it. */
async function takeable(
  deps: AutoMergeTickDeps,
  pull: PullRef,
  worked: WorkedPulls,
): Promise<boolean> {
  if (worked.open.has(pull.url)) {
    return false;
  }
  const last = worked.settled.get(headKey(pull.url, pull.headSha));

  return last === undefined || retryDue(deps, last);
}

/** The wait is checked first, so a run that settled within it costs no read of why it failed. */
async function retryDue(
  deps: AutoMergeTickDeps,
  last: SettledRun,
): Promise<boolean> {
  const waited = deps.now() - Date.parse(last.finishedAt) >= RETRY_AFTER_MS;

  return waited && deps.failedOutside(last);
}

export function headKey(url: string, headSha: string | undefined): string {
  return `${url}@${headSha ?? ""}`;
}

async function keep(
  pulls: readonly PullRef[],
  wanted: (pull: PullRef) => Promise<boolean>,
): Promise<PullRef[]> {
  const answers = await Promise.all(pulls.map(wanted));

  return pulls.filter((_, i) => answers[i]);
}
