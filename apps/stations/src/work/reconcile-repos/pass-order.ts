// How much one pass of the workflow update case writes, and who goes first (#4340). A version bump flags every onboarded repository at once, and the writes are what makes a pass long.

/** The repositories one pass writes a branch, commits and a pull request for, whether a write succeeds or fails. The rest wait for the following ticks. */
export const WRITES_PER_PASS = 25;

/** The tick is hourly (`cron.reconcile_repos.tick`), so the hour a pass runs in numbers it. */
const TICK_MS = 3_600_000;

/** The order a pass visits the repositories in: those with no recorded `workflow` error first, as given; then those with one, starting one batch further on than the pass before and wrapping around, so every failing repository is tried again within a bounded number of passes (FR-251) however many others fail. The start is worked out from the time of the tick, so nothing is stored. */
export function passOrder(
  repos: string[],
  errored: ReadonlySet<string>,
  at: Date,
): string[] {
  const clean = repos.filter((repo) => !errored.has(repo));
  const failing = repos.filter((repo) => errored.has(repo));
  const pass = Math.floor(at.getTime() / TICK_MS);
  const start = (pass * WRITES_PER_PASS) % Math.max(failing.length, 1);

  return [...clean, ...failing.slice(start), ...failing.slice(0, start)];
}

/** The writes a pass has left. A repository claims once, however often it asks; a repository refused is named so the summary can say what waits. */
export interface WriteBudget {
  claim(repo: string): boolean;
  readonly written: string[];
  readonly deferred: string[];
}

export function writeBudget(limit = WRITES_PER_PASS): WriteBudget {
  const written: string[] = [];
  const deferred: string[] = [];

  return {
    written,
    deferred,
    claim(repo) {
      if (!written.includes(repo) && !deferred.includes(repo)) {
        (written.length < limit ? written : deferred).push(repo);
      }

      return written.includes(repo);
    },
  };
}
