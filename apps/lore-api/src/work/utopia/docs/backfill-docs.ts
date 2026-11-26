// Mirrors every spec, ADR and other markdown document on a repo's default branch, for documents ingested before the mirror existed: the files CI ingests, read at the branch's head commit and pushed through the mirror an ingest uses; then a document Lore recorded as mirrored that the tree no longer holds is unmirrored, as its deletion's ingest would have, and so is a source or test file the ledger holds.

import { errorMessage, mapWithLimit } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  combineOutcomes,
  mirrorFailure,
  type MirrorOutcome,
} from "@re-cinq/lore-shared/utopia/push-items.js";
import { vanishedDocuments } from "@re-cinq/lore-shared/utopia/mirror-document.js";
import type { UtopiaBackfillSummary } from "@re-cinq/lore-shared/utopia/backfill-summary.js";
import {
  docsToMirror,
  INGEST_MANIFEST_PATH,
  type DocToMirror,
} from "./ingested-docs.js";
import type { MirroredDoc } from "./mirror-doc.js";
import {
  fileTombstones,
  headReadsOf,
  readHeldFiles,
  type HeldRead,
  type VanishedFileDeps,
} from "../test-coverage/vanished-files.js";

export interface BackfillFiles {
  defaultBranch(): Promise<string>;
  headSha(branch: string): Promise<string>;
  tree(ref: string): Promise<string[]>;
  read(path: string, ref: string): Promise<string | null>;
}

/** The documents' walk also asks whether a vanished document is still gone. */
export interface DocBackfillFiles extends BackfillFiles {
  /** The file at `ref`, null only when the repo has none there; a failed read throws. */
  readStrict(path: string, ref: string): Promise<string | null>;
}

export interface DocBackfillDeps {
  files: DocBackfillFiles;
  mirror(doc: MirroredDoc): Promise<MirrorOutcome>;
  vanished: VanishedDocDeps;
  /** The source and test files the ledger holds, tombstoned once the head no longer has them; absent, no file is. */
  vanishedFiles?: VanishedFileDeps;
}

/** The documents Lore records as mirrored, read before the tree so one an ingest mirrors meanwhile is in it, and the unmirroring of one the tree no longer holds. */
export interface VanishedDocDeps {
  mirrored(): Promise<string[]>;
  unmirror(path: string): Promise<MirrorOutcome>;
  /** Mirrors a document the head holds again after its tombstone whole, its statements pushed as an ingest pushes them even where the ledger still holds their ids, since the tombstone marked them missing. */
  restore(doc: MirroredDoc): Promise<MirrorOutcome>;
  /** Clears the statement ids the ledger holds for a document, so its next mirror pushes its statements whole. */
  forgetStatements(path: string): Promise<void>;
  /** Sweeps the sources once more when an earlier tombstone's sweep failed and was recorded as owed, then forgets it; a failed sweep throws and stays owed. */
  sweepOwed?(): Promise<void>;
}

type DocResult = Pick<MirrorOutcome, "created" | "updated" | "unchanged"> & {
  failure: string | null;
};

export const CONCURRENCY = 2;
const NOTHING_LANDED = { created: 0, updated: 0, unchanged: 0 };
const KEPT: MirrorOutcome = { items: 0, ...NOTHING_LANDED, failed: [] };

export async function backfillDocuments(
  deps: DocBackfillDeps,
  branch: string,
): Promise<UtopiaBackfillSummary> {
  const held = await recorded(deps);
  const commit = await deps.files.headSha(branch);
  const tree = await deps.files.tree(commit);
  const docs = await docsAt(deps.files, commit, tree);
  const results = await mapWithLimit(docs, CONCURRENCY, (doc) =>
    backfillDoc(deps, { ...doc, commit }),
  );
  const gone = await unmirrorGone(deps, branch, held, tree);
  const owed = await sweepOwed(deps.vanished);
  const nothing = { ...NOTHING_LANDED, failed: [] };

  return [...results, ...gone, ...owed].reduce(tally, {
    commit,
    documents: docs.length,
    ...nothing,
  });
}

/** What Lore records as mirrored, read before the tree, so a document or file an ingest mirrors meanwhile is in it. */
async function recorded(
  deps: DocBackfillDeps,
): Promise<{ docs: string[]; files: HeldRead | null }> {
  const docs = await deps.vanished.mirrored();
  const files = deps.vanishedFiles
    ? await readHeldFiles(deps.vanishedFiles)
    : null;

  return { docs, files };
}

/** The documents the tree no longer holds, unmirrored, then the source and test files, each tombstoned through the head guard and its failure named under its ledger key; a ledger that could not be read tombstones no file and is named under `files`. */
async function unmirrorGone(
  deps: DocBackfillDeps,
  branch: string,
  held: { docs: string[]; files: HeldRead | null },
  tree: string[],
): Promise<DocResult[]> {
  const docs = await unmirrorVanished(deps, branch, held.docs, tree);
  const heads = headReadsOf(deps.files);
  const files =
    held.files && deps.vanishedFiles
      ? fileTombstones(deps.vanishedFiles, heads, held.files, tree)
      : [];
  const gone = await mapWithLimit(files, CONCURRENCY, ({ key, tombstone }) =>
    settledDoc(key, async () => {
      await tombstone();

      return KEPT;
    }),
  );

  return [...docs, ...gone];
}

async function docsAt(
  files: DocBackfillFiles,
  commit: string,
  tree: string[],
): Promise<DocToMirror[]> {
  return docsToMirror(tree, await files.read(INGEST_MANIFEST_PATH, commit));
}

/** Each mirrored document the tree no longer holds is unmirrored as a deleted one, its failure named like a document's; a refused tree unmirrors none and says so in one line. */
async function unmirrorVanished(
  deps: DocBackfillDeps,
  branch: string,
  mirrored: string[],
  tree: string[],
): Promise<DocResult[]> {
  const selection = vanishedDocuments(mirrored, tree);

  if (selection.outcome !== "ok") {
    console.warn(
      `[utopia] refusing to unmirror ${selection.candidateCount} of ${selection.inScopeDocCount} mirrored documents absent from the tree, which looks like a failed read`,
    );

    return [];
  }

  return mapWithLimit(selection.candidates, CONCURRENCY, (path) =>
    settledDoc(path, () => unmirrorIfStillGone(deps, branch, path)),
  );
}

/** The sweep an earlier failed one left owed (FR21.4), its failure named under `sweep`. */
async function sweepOwed(vanished: VanishedDocDeps): Promise<DocResult[]> {
  const sweep = vanished.sweepOwed?.bind(vanished);

  return sweep
    ? [
        await settledDoc("sweep", async () => {
          await sweep();

          return KEPT;
        }),
      ]
    : [];
}

/** Checked again at the branch's head right before the tombstone: a push may have restored the document, and its ingest mirrored it, while the backfill ran. A read that fails throws, so the document is kept and named as failed. */
async function unmirrorIfStillGone(
  deps: DocBackfillDeps,
  branch: string,
  path: string,
): Promise<MirrorOutcome> {
  if (await heldAgain(deps, branch, path)) {
    return KEPT;
  }
  const tombstone = await attempted(() => deps.vanished.unmirror(path));
  const restored = await remirrorIfRestored(deps, branch, path).catch(
    (failure: unknown) => keptAfter(tombstone, path, failure),
  );

  if ("failure" in tombstone) {
    throw tombstone.failure;
  }

  return combineOutcomes(tombstone.outcome, restored);
}

async function heldAgain(
  deps: DocBackfillDeps,
  branch: string,
  path: string,
): Promise<boolean> {
  const head = await deps.files.headSha(branch);
  const held = (await deps.files.readStrict(path, head)) !== null;

  if (held) {
    console.warn(
      `[utopia] keeping ${path}: ${branch} holds it again at ${head}`,
    );
  }

  return held;
}

type Attempt = { outcome: MirrorOutcome } | { failure: unknown };

/** A tombstone's outcome, or what it threw: a restore is looked for after every tombstone attempt, also one whose sweep failed after the tombstones landed. */
async function attempted(
  tombstone: () => Promise<MirrorOutcome>,
): Promise<Attempt> {
  try {
    return { outcome: await tombstone() };
  } catch (failure) {
    return { failure };
  }
}

/** A failed re-mirror after a failed tombstone is logged, so the tombstone's own failure is the one reported; after a tombstone that landed it is the failure. */
function keptAfter(
  tombstone: Attempt,
  path: string,
  failure: unknown,
): MirrorOutcome {
  if (!("failure" in tombstone)) {
    throw failure;
  }
  console.warn(
    `[utopia] mirroring ${path} again failed: ${errorMessage(failure)}`,
  );

  return KEPT;
}

/** Checked once more after the tombstone: a push that restored the document, and an ingest that mirrored it, between the check above and the tombstone lost that mirror to the tombstone, so the document is restored from the head that holds it; an ingest mirroring it at the same time pushes the same text. When the look-up fails, the document's statement ids are cleared from the ledger, so the next backfill pushes its statements whole rather than keep ids a retried sweep may delete. */
async function remirrorIfRestored(
  deps: DocBackfillDeps,
  branch: string,
  path: string,
): Promise<MirrorOutcome> {
  try {
    return await restoreAtSteadyHead(deps, branch, path);
  } catch (failure) {
    await deps.vanished.forgetStatements(path);
    throw failure;
  }
}

const RESTORE_TRIES = 3;
const MOVED = Symbol("moved");

/** A branch that moves on between the read and the push, through a push that may not touch the document, is read again at its new head; one that keeps moving leaves the document to the next backfill with its statement ids cleared. */
async function restoreAtSteadyHead(
  deps: DocBackfillDeps,
  branch: string,
  path: string,
): Promise<MirrorOutcome> {
  for (let tries = 0; tries < RESTORE_TRIES; tries++) {
    const restored = await restoreAtHead(deps, branch, path);

    if (restored !== MOVED) {
      return restored;
    }
  }
  console.warn(
    `[utopia] leaving ${path} to the next backfill: ${branch} kept moving`,
  );
  await deps.vanished.forgetStatements(path);

  return KEPT;
}

async function restoreAtHead(
  deps: DocBackfillDeps,
  branch: string,
  path: string,
): Promise<MirrorOutcome | typeof MOVED> {
  const head = await deps.files.headSha(branch);
  const doc = await restorableAt(deps.files, head, path);

  if (!doc) {
    return KEPT;
  }

  if (!(await stillAt(deps, branch, head, path))) {
    return MOVED;
  }
  console.warn(
    `[utopia] mirroring ${path} again: ${branch} holds it again at ${head}`,
  );

  return deps.vanished.restore(doc);
}

/** The document as the head holds it, null when it holds no such file or the mirror takes no document at that path. */
async function restorableAt(
  files: DocBackfillFiles,
  head: string,
  path: string,
): Promise<MirroredDoc | null> {
  const content = await files.readStrict(path, head);
  const doc =
    content === null ? undefined : (await docsAt(files, head, [path])).at(0);

  return content === null || !doc ? null : { ...doc, content, commit: head };
}

/** Whether the branch still stands at the head the restored text was read at, right before it is pushed: once it moved, an ingest of the newer head may have changed or deleted the document already, so the older text is not pushed over it, and the document is read again at the newer head. */
async function stillAt(
  deps: DocBackfillDeps,
  branch: string,
  head: string,
  path: string,
): Promise<boolean> {
  const now = await deps.files.headSha(branch);

  if (now !== head) {
    console.warn(
      `[utopia] reading ${path} again: ${branch} moved on from ${head} to ${now}`,
    );
  }

  return now === head;
}

function backfillDoc(
  deps: DocBackfillDeps,
  doc: DocToMirror & { commit: string },
): Promise<DocResult> {
  return settledDoc(doc.path, async () => {
    const content = await deps.files.read(doc.path, doc.commit);

    enforceTrue(content !== null, Error, `not found at ${doc.commit}`);

    return deps.mirror({ ...doc, content });
  });
}

/** One document's counts, and its failure as `<path>: <message>` whether a push failed or the mirror threw. */
async function settledDoc(
  path: string,
  mirror: () => Promise<MirrorOutcome>,
): Promise<DocResult> {
  try {
    const outcome = await mirror();
    const failure = mirrorFailure(outcome);

    return { ...outcome, failure: failure && `${path}: ${failure}` };
  } catch (error) {
    return { ...NOTHING_LANDED, failure: `${path}: ${errorMessage(error)}` };
  }
}

function tally(
  summary: UtopiaBackfillSummary,
  result: DocResult,
): UtopiaBackfillSummary {
  return {
    ...summary,
    created: summary.created + result.created,
    updated: summary.updated + result.updated,
    unchanged: summary.unchanged + result.unchanged,
    failed: result.failure
      ? [...summary.failed, result.failure]
      : summary.failed,
  };
}
