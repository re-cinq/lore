"use client";

import type { PlanKind } from "@re-cinq/planning-document";
import type { Doc } from "yjs";
import PlanOutlineActions from "./PlanOutlineActions";
import { useSectionsWaitingForRefine } from "./useSectionsWaitingForRefine";

type PlanOutlineFooterProps = Omit<
  React.ComponentProps<typeof PlanOutlineActions>,
  "sectionsWaiting"
> & {
  document: Doc;
  type: PlanKind;
};

/** The outline's actions, told how many sections wait for a refine in the live document. */
export default function PlanOutlineFooter({
  document,
  type,
  ...outline
}: PlanOutlineFooterProps) {
  const sectionsWaiting = useSectionsWaitingForRefine(document, type);

  return <PlanOutlineActions {...outline} sectionsWaiting={sectionsWaiting} />;
}
