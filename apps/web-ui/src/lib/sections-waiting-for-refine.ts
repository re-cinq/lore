import {
  settledBySlot,
  templateFor,
  type BlockJson,
  type PlanKind,
} from "@re-cinq/planning-document";

const PROTOTYPE_SLOT = "prototype";

/** How many sections hold settled input no refine has used; the prototype is the sketch agent's, not a refine's. */
export function sectionsWaitingForRefine(
  blocks: readonly BlockJson[],
  type: PlanKind,
): number {
  const { slots: sections } = templateFor(type);
  const slots = sections
    .map(({ slot }) => slot)
    .filter((slot) => slot !== PROTOTYPE_SLOT);

  return settledBySlot(blocks, slots).size;
}
