// The source and test files Lore's ledger records as held in Utopia that the default branch's head no longer has, which the weekly backfill tombstones as a full ingest's prune does: under its fuse, and each through the head guard (../head-guard.ts).

import { selectPruneCandidates } from "@re-cinq/lore-shared";
import {
  tombstoneAtHead,
  type GuardedTombstone,
  type HeadReads,
} from "../head-guard.js";

/** The files the ledger holds (`heldPaths` of `code` and `test`), and the deleted test files whose tombstones are still owed (`pendingTestTombstonePaths`). */
export interface HeldFiles {
  code: string[];
  tests: string[];
  pendingTests: string[];
}

/** The ledger's held files and the tombstone of each; a source file the head holds again right after its tombstone is mirrored again from its text there, a test file from the default branch's latest stored report. */
export interface VanishedFileDeps {
  repo: string;
  held(): Promise<HeldFiles>;
  unmirrorCode(path: string): Promise<void>;
  restoreCode(path: string, content: string): Promise<void>;
  unmirrorTest(path: string): Promise<void>;
  restoreTest(path: string): Promise<void>;
}

/** What the ledger held when it was read, or what its read threw. */
export type HeldRead = { files: HeldFiles } | { failure: unknown };

/** One vanished file's guarded tombstone, named by its ledger key (`code:<path>`, `test:<path>`). */
export interface FileTombstone {
  key: string;
  tombstone(): Promise<void>;
}

export async function readHeldFiles(deps: VanishedFileDeps): Promise<HeldRead> {
  try {
    return { files: await deps.held() };
  } catch (failure) {
    return { failure };
  }
}

/** The default branch's head, the branch read anew at every look-up as the ingest's guard reads it, so a default branch renamed while the backfill runs is the one checked, and a file's text there; the guard's lines are logged under `[utopia]`. */
export function headReadsOf(files: {
  defaultBranch(): Promise<string>;
  headSha(branch: string): Promise<string>;
  readStrict(path: string, ref: string): Promise<string | null>;
}): HeadReads {
  return {
    logTag: "[utopia]",
    failOnUnreadableHead: true,
    defaultBranchHead: async () => files.headSha(await files.defaultBranch()),
    readAt: (repo, path, commit) => files.readStrict(path, commit),
  };
}

/** The vanished files' tombstones, or, when the ledger could not be read, none but one under `files` that throws what the read threw, so the backfill names it. */
export function fileTombstones(
  deps: VanishedFileDeps,
  heads: HeadReads,
  read: HeldRead,
  tree: string[],
): FileTombstone[] {
  if ("failure" in read) {
    return [{ key: "files", tombstone: () => Promise.reject(read.failure) }];
  }

  return vanishedFileTombstones(deps, heads, read.files, tree);
}

/** The guarded tombstone of every held file a complete tree of the head no longer holds, and of every deleted test file whose tombstones are owed that it does not hold again; a file the tree still has stays, whatever the manifest selects. */
function vanishedFileTombstones(
  deps: VanishedFileDeps,
  heads: HeadReads,
  held: HeldFiles,
  tree: string[],
): FileTombstone[] {
  const guard = (path: string, tombstone: GuardedPath) => () =>
    tombstoneAtHead(heads, deps.repo, { path, ...tombstone });

  return [
    ...vanishedCode(deps.repo, held, tree).map((path) => ({
      key: `code:${path}`,
      tombstone: guard(path, codeTombstone(deps, path)),
    })),
    ...vanishedTests(deps.repo, held, tree).map((path) => ({
      key: `test:${path}`,
      tombstone: guard(path, testTombstone(deps, path)),
    })),
  ];
}

type GuardedPath = Omit<GuardedTombstone, "path">;

function codeTombstone(deps: VanishedFileDeps, path: string): GuardedPath {
  return {
    tombstone: () => deps.unmirrorCode(path),
    restore: (content) => deps.restoreCode(path, content),
  };
}

function testTombstone(deps: VanishedFileDeps, path: string): GuardedPath {
  return {
    tombstone: () => deps.unmirrorTest(path),
    restore: () => deps.restoreTest(path),
  };
}

function vanishedCode(repo: string, held: HeldFiles, tree: string[]): string[] {
  return fused(repo, "source", held.code, tree) ?? [];
}

/** A refused tree retries no owed tombstone either, and an empty one none: it looks like a failed read. */
function vanishedTests(
  repo: string,
  held: HeldFiles,
  tree: string[],
): string[] {
  const vanished = fused(repo, "test", held.tests, tree);
  const present = new Set(tree);
  const owed = held.pendingTests.filter((path) => !present.has(path));

  return vanished && present.size > 0
    ? [...new Set([...vanished, ...owed])]
    : [];
}

/** The held files absent from the tree, or null when the full ingest's fuse refuses them as a failed read (more than 2 and more than half of those held), logged as one line; an empty tree answers none. */
function fused(
  repo: string,
  noun: string,
  held: string[],
  tree: string[],
): string[] | null {
  const selection = selectPruneCandidates(held, tree, () => true);

  if (selection.outcome === "ok") {
    return selection.candidates;
  }
  console.warn(
    `[utopia] ${repo}: refusing to tombstone ${selection.candidateCount} of ${selection.inScopeDocCount} held ${noun} files absent from the tree, which looks like a failed read`,
  );

  return null;
}
