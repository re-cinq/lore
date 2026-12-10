// Mirrors every spec, ADR and other markdown document on a repo's default branch into its Utopia knowledge base, for documents ingested before the mirror existed. The branch's commits above the stored cursor follow them, then the issues and pull requests updated since theirs, then the tags and releases, then the repo's memories and episodes.

import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  mirrorDocument,
  unmirrorDocument,
  type DocTargets,
} from "@re-cinq/lore-shared/utopia/mirror-document.js";
import type { UtopiaBackfillSummary } from "@re-cinq/lore-shared/utopia/backfill-summary.js";
import type { UtopiaEnv } from "@re-cinq/lore-shared/utopia/utopia-client.js";
import type { Pool } from "pg";
import { projectFor } from "../../outbound/project-boot.js";
import {
  backfillDocuments,
  type DocBackfillDeps,
} from "./docs/backfill-docs.js";
import {
  commitHistoryDepsFor,
  mirrorBranchCommits,
  type CommitHistoryDeps,
} from "./git-history/utopia-commits.js";
import {
  mirrorTracker,
  trackerDepsFor,
  type TrackerDeps,
} from "./github/utopia-tracker.js";
import {
  mirrorReleases,
  releaseDepsFor,
  type ReleaseDeps,
} from "./github/utopia-releases.js";
import {
  memoryWalkDepsFor,
  mirrorMemoryBacklog,
  type MemoryWalkDeps,
} from "./memory/utopia-memory.js";
import { docTargetsFor } from "./docs/mirror-doc.js";
import {
  forgetOwedSweep,
  heldPaths,
  mirroredDocPaths,
  owedSweepGeneration,
  pendingTestTombstonePaths,
  savePushedItems,
} from "../../outbound/utopia/pushed-items.js";
import { unmirrorTestFilesFor } from "./test-coverage/mirror-coverage.js";
import {
  mirrorCodeFor,
  unmirrorCodeFor,
} from "./test-coverage/mirror-code-delta.js";
import type { VanishedFileDeps } from "./test-coverage/vanished-files.js";
import { restoreTestFile } from "./test-coverage/backfill-coverage.js";
import { coverageBackfillDepsFor } from "./test-coverage/coverage-backfill-deps.js";
import { repoKnowledgeBase } from "./repo-mirror.js";
import { sweepKindSource } from "./kind-source.js";

export interface BackfillDeps extends DocBackfillDeps {
  /** The default branch's commits above the stored cursor, pushed after the documents (FR12). */
  history: CommitHistoryDeps;
  /** The issues and pull requests updated since the stored cursor, pushed after the commits (FR14). */
  tracker: TrackerDeps;
  /** The repo's tags and published releases, pushed after the tracker walk (FR15). */
  releases: ReleaseDeps;
  /** The repo's memories and episodes above their cursors, pushed after the releases (FR16). */
  memory: MemoryWalkDeps;
}

export async function backfillRepo(
  deps: BackfillDeps,
): Promise<UtopiaBackfillSummary> {
  const branch = await deps.files.defaultBranch();
  const documents = await backfillDocuments(deps, branch);
  const commits = await mirrorBranchCommits(deps.history, branch);
  const tracker = await mirrorTracker(deps.tracker);
  const releases = await mirrorReleases(deps.releases);
  const memory = await mirrorMemoryBacklog(deps.memory);
  const walks = [commits, tracker, releases, ...Object.values(memory)];

  return {
    ...documents,
    failed: [...documents.failed, ...walks.flatMap((walk) => walk.failed)],
    commits,
    tracker,
    releases,
    memory,
  };
}

/** GitHub reads and the mirrors to the repo's sources, the repo set up first where the deployment may; null when the repo has no knowledge base and the deployment cannot set one up. */
export async function backfillDepsFor(
  pool: Pool,
  repo: string,
): Promise<BackfillDeps | null> {
  if (!(await repoKnowledgeBase(pool, repo))) {
    return null;
  }
  const { repo: files, settings } = await projectFor(repo);
  const walks = { pool, repo, files, settings };

  return {
    files,
    ...docMirrorFor(pool, repo),
    vanishedFiles: vanishedFilesOf(pool, repo),
    history: commitHistoryDepsFor(walks),
    tracker: trackerDepsFor(walks),
    releases: releaseDepsFor(walks),
    memory: memoryWalkDepsFor(pool, { name: repo, repo: true }),
  };
}

/** The documents' sources are had on the first document mirrored or unmirrored, so a walk of commits or issues creates none. A document already mirrored keeps its statements as pushed: ingest pushes them again on a real edit. A sweep owed since one failed is run once more. */
function docMirrorFor(
  pool: Pool,
  repo: string,
): Pick<BackfillDeps, "mirror" | "vanished"> {
  const targets = heldTargets(pool, repo);

  return {
    mirror: async (doc) =>
      mirrorDocument(
        await targets(),
        { repo, ...doc },
        { skipMirroredStatements: true },
      ),
    vanished: vanishedDocsOf(pool, repo, targets),
  };
}

/** The documents Lore records as mirrored, the tombstone of one the head no longer holds, its restore whole, statements included, when the head holds it again, and the sweep a failed one left owed. */
function vanishedDocsOf(
  pool: Pool,
  repo: string,
  targets: () => Promise<DocTargets>,
): BackfillDeps["vanished"] {
  return {
    mirrored: () => mirroredDocPaths(pool, repo),
    unmirror: async (path) => unmirrorDocument(await targets(), path),
    forgetStatements: (path) => savePushedItems(pool, repo, path, []),
    restore: async (doc) => mirrorDocument(await targets(), { repo, ...doc }),
    sweepOwed: owedSweepOf(pool, repo),
  };
}

/** The source and test files the ledger holds and the deleted test files whose tombstones are owed, each tombstoned as a code or test-report delta tombstones it, and a source file mirrored again as a code delta mirrors it. */
function vanishedFilesOf(pool: Pool, repo: string): VanishedFileDeps {
  return {
    repo,
    held: async () => ({
      code: await heldPaths(pool, repo, "code"),
      tests: await heldPaths(pool, repo, "test"),
      pendingTests: await pendingTestTombstonePaths(pool, repo),
    }),
    unmirrorCode: (path) => unmirrorCodeFor(repo, [path], pool),
    restoreCode: (path, content) =>
      mirrorCodeFor(repo, { files: [{ path, content }] }, pool),
    unmirrorTest: (path) => unmirrorTestFilesFor(repo, [path], pool),
    restoreTest: restoreTestOf(pool, repo),
  };
}

/** A test file's tests pushed again from the default branch's latest stored report, as the coverage backfill pushes one the ledger holds nothing for. */
function restoreTestOf(
  pool: Pool,
  repo: string,
): VanishedFileDeps["restoreTest"] {
  return async (path) => {
    const coverage = await coverageBackfillDepsFor(pool, repo);

    enforceTrue(coverage, Error, `${repo} has no Utopia knowledge base`);
    await restoreTestFile(
      coverage!,
      await coverage!.files.defaultBranch(),
      path,
    );
  };
}

/** The sweep an earlier failed one left owed, run once more over the repo's docs and test-coverage sources it already has, with the deployment's write token and no source created, and then forgotten, unless a sweep was owed again meanwhile; nothing when none is owed. */
export function owedSweepOf(
  pool: Pool,
  repo: string,
  env: UtopiaEnv = process.env,
): () => Promise<void> {
  return async () => {
    const owed = await owedSweepGeneration(pool, repo);

    if (owed !== null) {
      await Promise.all([
        sweepKindSource(pool, repo, "docs", env),
        sweepKindSource(pool, repo, "test-coverage", env),
      ]);
      await forgetOwedSweep(pool, repo, owed);
    }
  };
}

function heldTargets(pool: Pool, repo: string): () => Promise<DocTargets> {
  let targets: Promise<DocTargets | null> | undefined;

  return async () => {
    targets ??= docTargetsFor(pool, repo);
    const held = await targets;

    enforceTrue(
      held,
      Error,
      `${repo} has no Utopia knowledge base to mirror to`,
    );

    return held!;
  };
}
