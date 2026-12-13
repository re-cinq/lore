import {
  docPushOrder,
  docSetHeldBack,
} from "../../../outbound/utopia/doc-push-order.js";
import { withDocEdgeWriteLock } from "../test-coverage/coverage-write-ledger.js";
// The ingest-side door for specs, ADRs and other markdown documents: the whole file goes to the repo's `docs` Utopia source and its statements to the `test-coverage` one, a failed item failing the ingest so it is logged and counted.

import { getPool } from "@re-cinq/lore-server-core/platform/db.js";
import type { MirroredDocKind } from "@re-cinq/lore-shared/utopia/doc-statements.js";
import {
  mirrorDocument,
  unmirrorDocument,
  type DocTargets,
} from "@re-cinq/lore-shared/utopia/mirror-document.js";
import { utopiaConfigured } from "@re-cinq/lore-shared/utopia/utopia-client.js";
import type { Pool } from "pg";
import { projectFor } from "../../../outbound/project-boot.js";
import {
  oweSweep,
  pushedItemsFor,
  saveDocListing,
  savePushedItems,
} from "../../../outbound/utopia/pushed-items.js";
import {
  kindDocumentDeps,
  coverageMirrorDeps,
  sweepKindSource,
} from "../kind-source.js";
import { settled } from "../repo-mirror.js";
import { utopiaRepoName } from "../../../outbound/utopia/utopia-repo-name.js";

export interface MirroredDoc {
  path: string;
  content: string;
  kind: MirroredDocKind;
  commit: string;
}

export async function mirrorDocFor(
  repo: string,
  doc: MirroredDoc,
): Promise<void> {
  const targets = utopiaConfigured()
    ? await docTargetsFor(getPool(), repo)
    : null;

  if (targets) {
    const named = await utopiaRepoName(getPool(), repo);

    settled(await mirrorDocument(targets, { repo: named, ...doc }));
  }
}

export async function unmirrorDocFor(
  repo: string,
  path: string,
): Promise<void> {
  const targets = utopiaConfigured()
    ? await docTargetsFor(getPool(), repo)
    : null;

  if (targets) {
    settled(await unmirrorDocument(targets, path));
  }
}

/** The repo's `docs` and `test-coverage` sources, or null when it has no knowledge base to mirror to. The statements read a linked test file from GitHub when its link names no title; a sweep clears both sources of what their tombstones marked. */
export async function docTargetsFor(
  pool: Pool,
  repo: string,
): Promise<DocTargets | null> {
  const text = await kindDocumentDeps(pool, repo, "docs");
  const statements = text && (await coverageMirrorDeps(pool, repo));
  const { repo: files } = await projectFor(repo);

  if (!text || !statements) {
    return null;
  }
  const { edges, ...pushes } = statements;
  const readTest = (path: string, commit: string) => files.read(path, commit);

  return {
    text,
    statements: { ...pushes, readTest },
    ...(edges ? { edges } : {}),
    ...docUpkeep(pool, repo),
  };
}

type DocUpkeep = Pick<
  DocTargets,
  | "ledger"
  | "listing"
  | "sweepMissing"
  | "owedSweep"
  | "withDocEdgeWrite"
  | "pushOrder"
  | "heldBack"
>;

/** The ids last pushed per path, each document's kind and status, the sweep of both sources that deletes what a tombstone only marked, and the record of one owed after it failed. */
function docUpkeep(pool: Pool, repo: string): DocUpkeep {
  return {
    ledger: {
      pushedFor: (path) => pushedItemsFor(pool, repo, path),
      record: (path, externalIds) =>
        savePushedItems(pool, repo, path, externalIds),
    },
    listing: docListing(pool, repo),
    sweepMissing: () => sweepDocSources(pool, repo),
    owedSweep: { owe: () => oweSweep(pool, repo) },
    ...docEdgeLock(pool, repo),
  };
}

/** The sweep of both sources that deletes what a tombstone only marked. */
async function sweepDocSources(pool: Pool, repo: string): Promise<void> {
  await Promise.all([
    sweepKindSource(pool, repo, "docs"),
    sweepKindSource(pool, repo, "test-coverage"),
  ]);
}

/** A document's edge set is written under the lock an ingest and a backfill of it share, which orders its pushes by a key drawn from the sequence every process shares. */
function docEdgeLock(
  pool: Pool,
  repo: string,
): Pick<DocTargets, "withDocEdgeWrite" | "pushOrder" | "heldBack"> {
  return {
    pushOrder: () => docPushOrder(pool, repo),
    heldBack: docSetHeldBack(repo),
    withDocEdgeWrite: (path, write) =>
      withDocEdgeWriteLock(pool, repo, path, write),
  };
}

/** Each document's kind and status, which the trace reads list documents by. */
function docListing(pool: Pool, repo: string): DocTargets["listing"] {
  return {
    list: (path, listing) => saveDocListing(pool, repo, path, listing),
  };
}
