// A document's edge set written under its write lock (specs/utopia-graph-mirror FR22.10), from the phases the repository's states stand at under that lock (FR22.1), so a state changed since the document's push began is written as it stands when the set is.

import {
  DOC_RELATIONS,
  docEdgeSetKey,
} from "../../../domain/utopia/docs/doc-edges.js";
import {
  NO_EDGE_PLAN,
  type EdgePlan,
} from "../../../domain/utopia/edges/edge-plan.js";
import {
  edgeSetsKeyOf,
  edgeSetsSettled,
  writeEdgeSets,
  type EdgeWriterDeps,
} from "../edges/write-edge-sets.js";
import type { MirrorOutcome } from "../push-items.js";
import type { DocTargets, PushedItemLedger } from "./mirror-document.js";

/** Writes the document's set, or deletes it once it has no edge, under the document's write lock; nothing while no document relation is moved, unless the document is deleted and the ledger still holds a set of it, landed or open. The plan is made under the lock, from the phases the repository stands at there, so a state changed since the push began is written as it stands now. */
export async function writeDocEdges(
  targets: DocTargets,
  path: string,
  { planOf, deleted = false }: DocEdgeWrite,
): Promise<MirrorOutcome> {
  const { edges } = targets;

  if (!edges) {
    return NOTHING_WRITTEN;
  }
  const write = (
    beforePush?: () => Promise<void>,
    ledger: PushedItemLedger = targets.ledger,
  ) => writeUnderLock(edges, ledger, { path, planOf, deleted, beforePush });

  return targets.withDocEdgeWrite?.(path, write) ?? write();
}

/** The set as the phases the ledger's lock reads plan it; nothing once no document relation is moved there. */
async function writeUnderLock(
  edges: EdgeWriterDeps,
  ledger: PushedItemLedger,
  { path, planOf, deleted, beforePush }: LockedDocWrite,
): Promise<MirrorOutcome> {
  const now = await phasesUnderLock(edges, ledger);
  const plan = { key: docEdgeSetKey(path), plan: planOf(now) };
  const writes =
    docRelationMoved(now) || (deleted && (await holdsSets(ledger, plan.key)));

  return writes
    ? writeEdgeSets(now, ledger, plan, beforePush)
    : NOTHING_WRITTEN;
}

/** Deletes a deleted document's sets, landed or open, under its write lock, whatever the states say. */
export function deleteDocEdges(
  targets: DocTargets,
  path: string,
): Promise<MirrorOutcome> {
  return writeDocEdges(targets, path, {
    planOf: () => NO_EDGE_PLAN,
    deleted: true,
  });
}

/** Whether the ledger holds a set of the key, landed or still open. */
async function holdsSets(
  ledger: PushedItemLedger,
  key: string,
): Promise<boolean> {
  const landed = await ledger.pushedFor(edgeSetsKeyOf(key));

  return landed.length > 0 || !(await edgeSetsSettled(ledger, key));
}

/** How a document's set is planned, and whether the document is deleted, so its sets go whatever the states. */
export interface DocEdgeWrite {
  planOf: (edges: EdgeWriterDeps) => EdgePlan;
  deleted?: boolean;
}

interface LockedDocWrite extends DocEdgeWrite {
  path: string;
  deleted: boolean;
  beforePush?: () => Promise<void>;
}

/** The edge writer with the phases a held lock reads, or as the push began when the ledger holds no lock. */
async function phasesUnderLock(
  edges: EdgeWriterDeps,
  ledger: PushedItemLedger,
): Promise<EdgeWriterDeps> {
  return ledger.edgePhases
    ? { ...edges, phases: await ledger.edgePhases() }
    : edges;
}

/** Whether a document relation is at `drain` or `edges`. */
function docRelationMoved(edges: EdgeWriterDeps): boolean {
  return DOC_RELATIONS.some((relation) => edges.phases.has(relation));
}

const NOTHING_WRITTEN: MirrorOutcome = {
  items: 0,
  created: 0,
  updated: 0,
  unchanged: 0,
  failed: [],
};
