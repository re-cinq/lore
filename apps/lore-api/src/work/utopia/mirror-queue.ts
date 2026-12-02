// Mirrors that run behind the request that asked for them, one at a time per repo in the order they were asked, so the parts of one test report reach Utopia in their order while CI already has its answer. The queue lives in this process: a lore-api that stops drops what it still holds, and the coverage ledger then sees a part missing and publishes nothing for that report.

import { errorMessage } from "@re-cinq/lore-shared";

/** How many of a repo's mirrors may wait behind the one running before a new request waits too: each holds its delta, up to a request body, so an upload faster than Utopia cannot fill lore-api's memory. */
const MAX_WAITING = 2;

const queues = new Map<string, Promise<void>[]>();

/** Runs `mirror` after every mirror queued for the repo before it; a failure is logged and never reaches the caller, which has long been answered. Settles once the repo's queue has room for it, at once unless {@link MAX_WAITING} mirrors already wait. */
export function queueMirror(
  repo: string,
  mirror: () => Promise<void>,
): Promise<void> {
  const key = repo.toLowerCase();
  const jobs = queues.get(key) ?? [];
  const room = jobs.at(-MAX_WAITING) ?? Promise.resolve();
  const next = (jobs.at(-1) ?? Promise.resolve())
    .then(mirror)
    .catch((failure: unknown) => {
      console.error(
        `[utopia-mirror] ${repo} queued mirror: ${errorMessage(failure)}`,
      );
    });

  jobs.push(next);
  queues.set(key, jobs);
  void next.then(() => done(key, next));

  return room;
}

function done(key: string, job: Promise<void>): void {
  const jobs = (queues.get(key) ?? []).filter((each) => each !== job);

  if (jobs.length === 0) {
    queues.delete(key);

    return;
  }
  queues.set(key, jobs);
}

/** Settles once every mirror queued for the repo so far has run. */
export async function queuedMirrorsDone(repo: string): Promise<void> {
  await queues.get(repo.toLowerCase())?.at(-1);
}
