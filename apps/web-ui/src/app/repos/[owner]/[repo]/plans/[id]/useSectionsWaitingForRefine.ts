"use client";

import { useEffect, useState } from "react";
import type { PlanKind } from "@re-cinq/planning-document";
import { readBlocks } from "@re-cinq/planning-yjs";
import type { Doc } from "yjs";
import { sectionsWaitingForRefine } from "@/lib/sections-waiting-for-refine";

/** The count of sections waiting for a refine, kept current as the live document changes. */
export function useSectionsWaitingForRefine(
  document: Doc,
  type: PlanKind,
): number {
  const [count, setCount] = useState(() => countIn(document, type));

  useEffect(() => {
    const recount = () => setCount(countIn(document, type));

    recount();
    document.on("update", recount);

    return () => document.off("update", recount);
  }, [document, type]);

  return count;
}

function countIn(document: Doc, type: PlanKind): number {
  return sectionsWaitingForRefine(readBlocks(document), type);
}
