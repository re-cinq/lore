// Where each relation of the mirror stands on its way from statement items to edges (docs/building-lore/utopia-edge-switchover.md). A repository's state per relation, `settings.utopia.edge_relations`, decides its writes and its reads: `statements` (the default) keeps the relation in the items; `draining` leaves it out of them, so Utopia's recompute retires the typed rows the statements made, and writes no edge; `writing` writes it as edges while the reads still follow the items; `edges` reads it from the edges too. The writes take the phases below: `drain` for `draining`, `edges` for `writing` and `edges`. `LORE_UTOPIA_EDGE_RELATIONS` (`covers:edges,validated_by:drain`) names the phases a deployment is to reach, nothing more.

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

/** Where a relation stands in one repository, in the order it moves. */
export type EdgeState = "statements" | "draining" | "writing" | "edges";

export const EDGE_STATES: readonly EdgeState[] = [
  "statements",
  "draining",
  "writing",
  "edges",
];

/** A repository's state per relation; a relation not named is at `statements`. */
export type EdgeStates = Readonly<Partial<Record<EdgeRelation, EdgeState>>>;

export const ALL_STATEMENTS: EdgeStates = {};

export function stateOf(states: EdgeStates, relation: EdgeRelation): EdgeState {
  return states[relation] ?? "statements";
}

/** The phases a repository's writes run under: `draining` drains, `writing` and `edges` write edges. */
export function writePhasesOf(states: EdgeStates): EdgePhases {
  const phases = EDGE_RELATIONS.flatMap(
    (relation): [EdgeRelation, EdgePhase][] => {
      const state = stateOf(states, relation);

      return state === "statements"
        ? []
        : [[relation, state === "draining" ? "drain" : "edges"]];
    },
  );

  return new Map(phases);
}

/** Whether a read follows the relation's edges rather than the statement items: only at `edges`, and only at the `file-lines` node level, where an edge's lines say what a span meets. */
export function readsFromEdges(
  states: EdgeStates,
  relation: EdgeRelation,
  level: NodeLevel = NODE_LEVEL,
): boolean {
  return level === "file-lines" && stateOf(states, relation) === "edges";
}

/** The states a repository's stored `edge_relations` names, or what is wrong with it: a relation that may not be an edge, a state that is none, the two outcomes apart, or an outcome ahead of `covers`. */
export function parseEdgeStates(
  stored: unknown,
): { states: EdgeStates } | { problem: string } {
  if (stored === undefined || stored === null) {
    return { states: ALL_STATEMENTS };
  }
  const problems = problemsOf(stored);

  return problems.length === 0
    ? { states: stored as EdgeStates }
    : { problem: problems.join("; ") };
}

/** What is wrong with stored states. The order is checked only once every entry is a known relation at a known state, so naming it reads nothing but strings. */
function problemsOf(stored: unknown): string[] {
  if (!isRecord(stored)) {
    return ["edge_relations must map each relation to its state"];
  }
  const named = Object.entries(stored).flatMap(entryProblem);

  return named.length > 0 ? named : orderProblems(stored as EdgeStates);
}

/** The repository's states, or every relation at `statements` when the stored ones are impossible, which `report` is told once. */
export function edgeStatesOf(
  stored: unknown,
  report: (problem: string) => void,
): EdgeStates {
  const parsed = parseEdgeStates(stored);

  if ("problem" in parsed) {
    report(parsed.problem);

    return ALL_STATEMENTS;
  }

  return parsed.states;
}

/** The states of the one repository a name finds in any case, from the rows that name finds: two rows, of repositories named apart only in case, read as every relation at `statements`, as no name may pick one of them, and so does none; `report` is told once of rows that are ambiguous or states that are impossible. */
export function heldEdgeStatesOf(
  rows: readonly { states: unknown }[],
  report: (problem: string) => void,
): EdgeStates {
  if (rows.length > 1) {
    report(`${rows.length} repositories have this name apart only in case`);

    return ALL_STATEMENTS;
  }

  return edgeStatesOf(rows.at(0)?.states, report);
}

function entryProblem([relation, state]: [string, unknown]): string[] {
  if (!(EDGE_RELATIONS as readonly string[]).includes(relation)) {
    return [
      `${relation} may not be an edge; it is one of ${EDGE_RELATIONS.join(", ")}`,
    ];
  }

  return (EDGE_STATES as readonly unknown[]).includes(state)
    ? []
    : [
        `${relation}: ${shownState(state)} is no state; it is one of ${EDGE_STATES.join(", ")}`,
      ];
}

/** A stored value as the warning names it: a string as it is, anything else by its JSON type, so naming it can never throw. */
function shownState(state: unknown): string {
  return typeof state === "string"
    ? state
    : `a ${state === null ? "null" : typeof state}`;
}

/** `validated_by` and `violated_by` move together, as one report can flip a test from one to the other, and neither moves ahead of `covers`. */
function orderProblems(states: EdgeStates): string[] {
  const covers = rankOf(states, "covers");
  const together =
    stateOf(states, "validated_by") === stateOf(states, "violated_by")
      ? []
      : [
          `validated_by (${stateOf(states, "validated_by")}) and violated_by (${stateOf(states, "violated_by")}) move together`,
        ];
  const ahead = OUTCOMES.filter(
    (outcome) => rankOf(states, outcome) > covers,
  ).map(
    (outcome) =>
      `${outcome} (${stateOf(states, outcome)}) is ahead of covers (${stateOf(states, "covers")})`,
  );

  return [...together, ...ahead];
}

const OUTCOMES: readonly EdgeRelation[] = ["validated_by", "violated_by"];

/** A state's place in the order; an unknown one, already named, counts as `statements`. */
function rankOf(states: EdgeStates, relation: EdgeRelation): number {
  return Math.max(0, EDGE_STATES.indexOf(stateOf(states, relation)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
