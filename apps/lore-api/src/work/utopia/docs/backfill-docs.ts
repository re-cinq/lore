// Mirrors every spec, ADR and other markdown document on a repo's default branch, for documents ingested before the mirror existed: the files CI ingests, read at the branch's head commit and pushed through the mirror an ingest uses; then a document Lore recorded as mirrored that the tree no longer holds is unmirrored, as its deletion's ingest would have.

import { errorMessage, mapWithLimit } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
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
}

/** The documents Lore records as mirrored, read before the tree so one an ingest mirrors meanwhile is in it, and the unmirroring of one the tree no longer holds. */
export interface VanishedDocDeps {
  mirrored(): Promise<string[]>;
  unmirror(path: string): Promise<MirrorOutcome>;
}

type DocResult = Pick<MirrorOutcome, "created" | "updated" | "unchanged"> & {
  failure: string | null;
};

export const CONCURRENCY = 2;
const NOTHING_LANDED = { created: 0, updated: 0, unchanged: 0 };

export async function backfillDocuments(
  deps: DocBackfillDeps,
  branch: string,
): Promise<UtopiaBackfillSummary> {
  const mirrored = await deps.vanished.mirrored();
  const commit = await deps.files.headSha(branch);
  const tree = await deps.files.tree(commit);
  const docs = await docsAt(deps.files, commit, tree);
  const results = await mapWithLimit(docs, CONCURRENCY, (doc) =>
    backfillDoc(deps, { ...doc, commit }),
  );
  const gone = await unmirrorVanished(deps, branch, mirrored, tree);
  const nothing = { ...NOTHING_LANDED, failed: [] };

  return [...results, ...gone].reduce(tally, {
    commit,
    documents: docs.length,
    ...nothing,
  });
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

const KEPT: MirrorOutcome = { items: 0, ...NOTHING_LANDED, failed: [] };

/** Checked again at the branch's head right before the tombstone: a push may have restored the document, and its ingest mirrored it, while the backfill ran. A read that fails throws, so the document is kept and named as failed. */
async function unmirrorIfStillGone(
  deps: DocBackfillDeps,
  branch: string,
  path: string,
): Promise<MirrorOutcome> {
  const head = await deps.files.headSha(branch);

  if ((await deps.files.readStrict(path, head)) !== null) {
    console.warn(
      `[utopia] keeping ${path}: ${branch} holds it again at ${head}`,
    );

    return KEPT;
  }

  return deps.vanished.unmirror(path);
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
