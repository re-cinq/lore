// The phases of the document relations a document's items and set were last written under, kept in the push ledger under `/edge-phases:doc:<path>`, so a backfill knows whether a document was written as the phases in force say.

import { DOC_RELATIONS } from "../../../domain/utopia/docs/doc-edges.js";
import type { EdgeWriterDeps } from "../edges/write-edge-sets.js";
import type { DocTargets } from "./mirror-document.js";

/** The moved document relations with their phases, as one word; empty while none is moved. */
export function docPhasesOf(edges: EdgeWriterDeps | undefined): string {
  return DOC_RELATIONS.flatMap((relation) => {
    const phase = edges?.phases.get(relation);

    return phase ? [`${relation}:${phase}`] : [];
  }).join(",");
}

/** Whether the document was last written under these phases; a document written before any relation moved has no row, which reads as none moved. A backfill keeps a document as pushed only then: after a relation moved, its items still carry the relation and its set is not written. */
export async function pushedUnder(
  targets: DocTargets,
  path: string,
  phases: string,
): Promise<boolean> {
  const [recorded = ""] = await targets.ledger.pushedFor(docPhasesKey(path));

  return recorded === phases;
}

/** Records the phases a document was written under; no row is written while none is moved and none was recorded, so a deployment that moves no relation keeps its ledger as it is. */
export async function recordPhases(
  targets: DocTargets,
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
