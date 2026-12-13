// The phases of the document relations a document's items and set were last written under, kept in the push ledger under `/edge-phases:doc:<path>`, so a backfill knows whether a document was written as the phases in force say.

import { DOC_RELATIONS } from "../../../domain/utopia/docs/doc-edges.js";
import {
  NO_EDGE_PHASES,
  type EdgePhases,
} from "../../../domain/utopia/edges/edge-phases.js";
import type { EdgeWriterDeps } from "../edges/write-edge-sets.js";
import type { DocTargets } from "./mirror-document.js";

/** The moved document relations with their phases, as one word; empty while none is moved. */
export function docPhasesOf(edges: EdgeWriterDeps | undefined): string {
  return docPhasesWord(edges?.phases ?? NO_EDGE_PHASES);
}

function docPhasesWord(phases: EdgePhases): string {
  return DOC_RELATIONS.flatMap((relation) => {
    const phase = phases.get(relation);

    return phase ? [`${relation}:${phase}`] : [];
  }).join(",");
}

/** The word recorded for a document whose items an earlier push landed after a later push wrote its set: no phases make it, so the next backfill pushes the document again. */
export const OVERTAKEN_ITEMS = "(items: overtaken)";

/** The phases a document's items and set were written under, as one word: those its lock read, under which its set was written or deleted, while its items, built from the phases its push began with, leave out the same document relations under both; else a word no phases make, naming both, so a backfill writes the document again. */
export function writtenPhasesOf(began: EdgePhases, read: EdgePhases): string {
  const set = docPhasesWord(read);
  const itemsAlike = DOC_RELATIONS.every(
    (relation) => began.has(relation) === read.has(relation),
  );

  return itemsAlike
    ? set
    : `${set || "none"} (items: ${docPhasesWord(began) || "none"})`;
}

/** Whether the document was last written under these phases; a document written before any relation moved has no row, which reads as none moved. A backfill keeps a document as pushed only then: after a relation moved, its items still carry the relation and its set is not written. */
export async function pushedUnder(
  targets: Pick<DocTargets, "ledger">,
  path: string,
  phases: string,
): Promise<boolean> {
  const [recorded = ""] = await targets.ledger.pushedFor(docPhasesKey(path));

  return recorded === phases;
}

/** Records the phases a document was written under, through the ledger given: the one its set's write lock holds, while it holds it, so a later push's record is not overwritten by an earlier one's; no row is written while none is moved and none was recorded, so a deployment that moves no relation keeps its ledger as it is. */
export async function recordPhases(
  targets: Pick<DocTargets, "ledger">,
  path: string,
  phases: string,
): Promise<void> {
  if (!(await pushedUnder(targets, path, phases))) {
    await targets.ledger.record(docPhasesKey(path), phases ? [phases] : []);
  }
}

/** The ledger key that holds the phases of the document relations a document's items and set were last written under: a leading `/`, which no repository path starts with. */
function docPhasesKey(path: string): string {
  return `/edge-phases:doc:${path}`;
}
