import {
  refineInputs,
  sectionHash,
  settledBySlot,
  templateFor,
  usesOf,
  type BlockJson,
  type PlanKind,
} from "@re-cinq/planning-document";
import type { RefineSection } from "@re-cinq/lore-shared/project/plans/refine-asks.js";

/** The Prototype section keeps its own Refine, on the sketch agent. */
const PROTOTYPE_SLOT = "prototype";

/** Refine all's sections: those with an answered question or resolved thread no Refine has written in yet, in the template's order, the Prototype section left out. */
export function refineAllSections(
  type: PlanKind,
  blocks: readonly BlockJson[],
): RefineSection[] {
  const slots = templateFor(type).slots.filter(
    ({ slot }) => slot !== PROTOTYPE_SLOT,
  );
  const settled = settledBySlot(
    blocks,
    slots.map(({ slot }) => slot),
  );

  return slots
    .filter(({ slot }) => settled.has(slot))
    .map(({ slot, title }) => sectionOf(blocks, slot, title));
}

function sectionOf(
  blocks: readonly BlockJson[],
  slot: string,
  title: string,
): RefineSection {
  const inputs = refineInputs(blocks, slot);

  return {
    slot,
    title,
    baseHash: sectionHash(blocks, slot),
    inputs,
    uses: usesOf(inputs),
  };
}
