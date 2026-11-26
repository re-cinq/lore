// A path a full ingest with no graph store found gone is tombstoned in Utopia only while the default branch's head lacks it, read right before the tombstone, and mirrored again when the head holds it once more right after: a push can restore a path, and its ingest mirror it, while the full ingest runs.

import { errorMessage } from "@re-cinq/lore-shared";
import type { IngestDeltaDeps } from "./ingest-delta-deps.js";
import { mirrorQuietly } from "../../../work/utopia/mirror-quietly.js";

type HeadReads = Pick<IngestDeltaDeps, "defaultBranchHead" | "readAt">;

/** One vanished path's tombstone, and how it is mirrored again from its text at the head; with no `restore` the weekly coverage backfill pushes it again, as it does every file the head holds and the ledger holds nothing for. */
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

/** The tombstone, unless the head holds the path or cannot be read for it, which keeps it; then the path is read at the head again, and restored when it is back. A failed tombstone or restore throws, for the caller's mirror to log and count. */
export async function tombstoneAtHead(
  deps: HeadReads,
  repo: string,
  guarded: GuardedTombstone,
): Promise<void> {
  if (await heldAtHead(deps, repo, guarded.path)) {
    return;
  }
  await guarded.tombstone();
  await restoreIfBack(deps, repo, guarded);
}

async function heldAtHead(
  deps: HeadReads,
  repo: string,
  path: string,
): Promise<boolean> {
  const reason = await keepReason(deps, repo, path);

  if (reason !== null) {
    notice(repo, `keeping ${path}: ${reason}`);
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
    return blocker === null ? undefined : notice(repo, `${path} ${blocker}`);
  }
  notice(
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
    return `is back at ${short(head)} after its tombstone; the weekly coverage backfill pushes it again`;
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

function notice(repo: string, line: string): void {
  console.warn(`[ingest-delta] ${repo}: ${line}`);
}
