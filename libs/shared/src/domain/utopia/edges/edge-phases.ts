// Where each relation of the mirror stands on its way from statement items to edges (docs/building-lore/utopia-edge-switchover.md). `drain`: the items stop carrying it, so Utopia's recompute retires the typed rows the statements made, and no edge is written yet. `edges`: the items still do not carry it, and it is written as edges. A relation not named stays in the items, as today. Set by `LORE_UTOPIA_EDGE_RELATIONS`, e.g. `covers:edges,validated_by:drain`; empty by default.

import { enforceTrue } from "../../../lib/enforce.js";
import {
  EDGE_RELATIONS,
  NODE_LEVEL,
  type EdgeRelation,
  type NodeLevel,
} from "./edge-assumptions.js";

export type EdgePhase = "drain" | "edges";

export type EdgePhases = ReadonlyMap<EdgeRelation, EdgePhase>;

export const NO_EDGE_PHASES: EdgePhases = new Map();

const PHASES: readonly string[] = ["drain", "edges"];

/** The phases a setting names; a relation that may not be an edge, or a phase that is none, stops the boot with its name. */
export function parseEdgePhases(setting: string | undefined): EdgePhases {
  const entries = (setting ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map(phaseEntry);

  return new Map(entries);
}

function phaseEntry(entry: string): [EdgeRelation, EdgePhase] {
  const [relation, phase] = entry.split(":").map((word) => word.trim());

  enforceTrue(
    (EDGE_RELATIONS as readonly string[]).includes(relation),
    Error,
    `LORE_UTOPIA_EDGE_RELATIONS: ${relation} may not be written as edges; it is one of ${EDGE_RELATIONS.join(", ")}`,
  );
  enforceTrue(
    PHASES.includes(phase),
    Error,
    `LORE_UTOPIA_EDGE_RELATIONS: ${entry} names no phase; write ${relation}:drain or ${relation}:edges`,
  );

  return [relation as EdgeRelation, phase as EdgePhase];
}

/** Whether the items leave the relation out: in either phase. */
export function leftOutOfItems(
  phases: EdgePhases,
  relation: EdgeRelation,
): boolean {
  return phases.has(relation);
}

export function writtenAsEdges(
  phases: EdgePhases,
  relation: EdgeRelation,
): boolean {
  return phases.get(relation) === "edges";
}

/** Whether every one of the relations is written as edges. */
export function allAsEdges(
  phases: EdgePhases,
  relations: readonly EdgeRelation[],
): boolean {
  return relations.every((relation) => writtenAsEdges(phases, relation));
}

/** The relations the reads that start from code follow: a test's outcome, a statement's code link and a test file's coverage. */
export const CODE_READ_RELATIONS: readonly EdgeRelation[] = [
  "covers",
  "validated_by",
  "violated_by",
  "implemented_by",
];

/** Whether those reads are answered from edges: once every relation they follow is written as edges, and only at the `file-lines` level, where an edge's lines say what a span meets. */
export function codeReadsFromEdges(
  phases: EdgePhases,
  level: NodeLevel = NODE_LEVEL,
): boolean {
  return level === "file-lines" && allAsEdges(phases, CODE_READ_RELATIONS);
}
