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
  NO_EDGE_PHASES,
  type EdgePhases,
} from "../../../domain/utopia/edges/edge-phases.js";
import {
  edgeSetsKeyOf,
  edgeSetsSettled,
  writeEdgeSets,
  type EdgeWriterDeps,
} from "../edges/write-edge-sets.js";
import type { MirrorOutcome } from "../push-items.js";
import type { DocTargets, PushedItemLedger } from "./mirror-document.js";
import { overtakenBy, recordBegan } from "./doc-edge-order.js";

/** Writes the document's set, or deletes it once it has no edge, under the document's write lock; nothing while no document relation is moved, unless the document is deleted and the ledger still holds a set of it, landed or open. The plan is made under the lock, from the phases the repository stands at there, so a state changed since the push began is written as it stands now. */
export async function writeDocEdges(
  targets: DocTargets,
  path: string,
  how: DocEdgeWrite,
): Promise<MirrorOutcome> {
  const { edges } = targets;

  if (!edges) {
    await how.landed?.(NO_EDGE_PHASES, targets.ledger);

    return NOTHING_WRITTEN;
  }
  const locked = lockedWrite(targets, path, how);
  const write = (
    beforePush?: () => Promise<void>,
    ledger: PushedItemLedger = targets.ledger,
  ) => writeUnderLock(edges, ledger, { ...locked, beforePush });

  return targets.withDocEdgeWrite?.(path, write) ?? write();
}

/** The write as its lock runs it: the document, whether it is deleted, and who is told when the lock holds it back. */
function lockedWrite(
  targets: DocTargets,
  path: string,
  how: DocEdgeWrite,
): LockedDocWrite {
  return {
    ...how,
    path,
    deleted: how.deleted ?? false,
    heldBack: targets.heldBack,
  };
}

/** The set as the phases the ledger's lock reads plan it, nothing once no document relation is moved there, and nothing for a push that drew its number before the push that last wrote the set ({@link overtakenBy}), which the targets are told of and whose items, when they landed, are recorded as not current; once it landed, or none was written, the caller is told the phases the lock read, through the lock's ledger, before the lock is let go. */
async function writeUnderLock(
  edges: EdgeWriterDeps,
  ledger: PushedItemLedger,
  locked: LockedDocWrite,
): Promise<MirrorOutcome> {
  const recorded = await overtakenBy(ledger, locked.path, locked.began);

  if (recorded !== undefined) {
    locked.heldBack?.(locked.path, locked.began!, recorded);
    await locked.overtakenAfterItems?.(ledger);

    return NOTHING_WRITTEN;
  }
  const now = await phasesUnderLock(edges, ledger);
  const written = await writeSetOf(now, ledger, locked);

  if (written.failed.length === 0) {
    await locked.landed?.(now.phases, ledger);
  }

  return written;
}

/** The set as the phases read under the lock plan it, the order key of its push recorded first, before any request to Utopia, so a set Utopia accepted is never left behind an older key; a key recorded for a write that then failed still lets the same or a later key write. */
async function writeSetOf(
  now: EdgeWriterDeps,
  ledger: PushedItemLedger,
  { path, planOf, deleted, beforePush, began }: LockedDocWrite,
): Promise<MirrorOutcome> {
  const plan = { key: docEdgeSetKey(path), plan: planOf(now) };
  const writes =
    docRelationMoved(now) || (deleted && (await holdsSets(ledger, plan.key)));

  if (!writes) {
    return NOTHING_WRITTEN;
  }
  await recordBegan(ledger, path, began);

  return writeEdgeSets(now, ledger, plan, beforePush);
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

/** How a document's set is planned, whether the document is deleted, so its sets go whatever the states, the order key of its push, if it has one, who is told, once the set landed, the phases its lock read and the ledger the lock holds, and who is told, when its items landed but a later push wrote the set, the ledger the lock holds. */
export interface DocEdgeWrite {
  planOf: (edges: EdgeWriterDeps) => EdgePlan;
  deleted?: boolean;
  began?: string;
  landed?: (phases: EdgePhases, ledger: PushedItemLedger) => Promise<void>;
  overtakenAfterItems?: (ledger: PushedItemLedger) => Promise<void>;
}

interface LockedDocWrite extends DocEdgeWrite {
  path: string;
  deleted: boolean;
  heldBack: DocTargets["heldBack"];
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
