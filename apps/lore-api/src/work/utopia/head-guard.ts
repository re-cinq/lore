// A path a full ingest with no graph store, or the weekly backfill, found gone is tombstoned in Utopia only while the default branch's head lacks it, read right before the tombstone, and mirrored again when the head holds it once more right after: a push can restore a path, and its ingest mirror it, while the prune runs.

import { errorMessage } from "@re-cinq/lore-shared";
import { mirrorQuietly } from "./mirror-quietly.js";

/** The default branch's head and a path's text at a commit, null only when the repo has none there; a failed read throws. */
export interface HeadReads {
  defaultBranchHead(repo: string): Promise<string>;
  readAt(repo: string, path: string, commit: string): Promise<string | null>;
  /** The tag the guard's lines are logged under; `[ingest-delta]` when absent. */
  logTag?: string;
  /** The weekly backfill reports an unreadable head as an incomplete sweep. */
  failOnUnreadableHead?: boolean;
}

/** One vanished path's tombstone, and how it is mirrored again from its text at the head; with no `restore` the next default-branch test report that runs the file pushes it again, as a report pushes every test it ran. */
export interface GuardedTombstone {
  path: string;
  tombstone(): Promise<void>;
  restore?(content: string, head: string): Promise<void>;
}

/** Each guarded tombstone in turn, a failed one logged and counted as a failed mirror without stopping the next (see {@link mirrorQuietly}). */
export async function tombstonesAtHead(
  deps: HeadReads,
  repo: string,
  tombstones: GuardedTombstone[],
): Promise<void> {
  for (const guarded of tombstones) {
    await mirrorQuietly(repo, guarded.path, () =>
      tombstoneAtHead(deps, repo, guarded),
    );
  }
}

/** The tombstone, unless the head holds the path or cannot be read for it, which keeps it; then the path is read at the head again, after every tombstone attempt, also one that threw after some items were tombstoned, and restored when it is back. A failed tombstone throws, for the caller's mirror to log and count, after that look-up; a failed look-up or restore after a tombstone that landed throws too, and after one that failed it is logged. */
export async function tombstoneAtHead(
  deps: HeadReads,
  repo: string,
  guarded: GuardedTombstone,
): Promise<void> {
  if (await heldAtHead(deps, repo, guarded.path)) {
    return;
  }
  const failure = await tombstoneFailure(guarded);

  await restoreIfBack(deps, repo, guarded).catch((restoreFailure: unknown) =>
    keptAfter(deps, repo, { path: guarded.path, failure, restoreFailure }),
  );

  if (failure) {
    throw failure.thrown;
  }
}

/** What the tombstone threw, null when it landed. */
async function tombstoneFailure(
  guarded: GuardedTombstone,
): Promise<{ thrown: unknown } | null> {
  try {
    await guarded.tombstone();

    return null;
  } catch (thrown) {
    return { thrown };
  }
}

/** A failed look-up or restore after a failed tombstone is logged, so the tombstone's own failure is the one reported; after one that landed it is the failure. */
function keptAfter(
  deps: HeadReads,
  repo: string,
  after: {
    path: string;
    failure: { thrown: unknown } | null;
    restoreFailure: unknown;
  },
): void {
  if (!after.failure) {
    throw after.restoreFailure;
  }
  notice(
    deps,
    repo,
    `mirroring ${after.path} again failed: ${errorMessage(after.restoreFailure)}`,
  );
}

async function heldAtHead(
  deps: HeadReads,
  repo: string,
  path: string,
): Promise<boolean> {
  const reason = await keepReason(deps, repo, path);

  if (reason !== null) {
    notice(deps, repo, `keeping ${path}: ${reason}`);
  }

  return reason !== null;
}

/** Why the path is kept: the head holds it, or it could not be read there; null when the head lacks it. */
async function keepReason(
  deps: HeadReads,
  repo: string,
  path: string,
): Promise<string | null> {
  try {
    const { head, content } = await atHeadNow(deps, repo, path);

    return content === null
      ? null
      : `the default branch holds it at ${short(head)}`;
  } catch (failure) {
    if (deps.failOnUnreadableHead) {
      throw failure;
    }

    return `it was not read at the default branch's head: ${errorMessage(failure)}`;
  }
}

/** The text is pushed only while the head still stands where it was read, as the weekly backfill restores a document: once the head moved on, the newer head's ingest mirrors the path as that head has it. */
async function restoreIfBack(
  deps: HeadReads,
  repo: string,
  { path, restore }: GuardedTombstone,
): Promise<void> {
  const { head, content } = await atHeadNow(deps, repo, path);
  const blocker =
    content === null ? null : await blockerOf(deps, repo, head, restore);

  if (content === null || blocker !== null) {
    return blocker === null
      ? undefined
      : notice(deps, repo, `${path} ${blocker}`);
  }
  notice(
    deps,
    repo,
    `mirroring ${path} again: the default branch holds it again at ${short(head)}`,
  );
  await restore!(content, head);
}

/** What stops the restore of a path that is back: no way to mirror it here, or a head that moved on. */
async function blockerOf(
  deps: HeadReads,
  repo: string,
  head: string,
  restore: GuardedTombstone["restore"],
): Promise<string | null> {
  if (!restore) {
    return `is back at ${short(head)} after its tombstone; the next default-branch test report that runs it pushes it again`;
  }

  return (await deps.defaultBranchHead(repo)) === head
    ? null
    : `is back, but the default branch moved on from ${short(head)}, whose ingest mirrors it`;
}

/** The path's text at the head as it is now, and that head. */
async function atHeadNow(
  deps: HeadReads,
  repo: string,
  path: string,
): Promise<{ head: string; content: string | null }> {
  const head = await deps.defaultBranchHead(repo);

  return { head, content: await deps.readAt(repo, path, head) };
}

function short(sha: string): string {
  return sha.slice(0, 9);
}

function notice(deps: HeadReads, repo: string, line: string): void {
  console.warn(`${deps.logTag ?? "[ingest-delta]"} ${repo}: ${line}`);
}
