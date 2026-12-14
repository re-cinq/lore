// The order a repository's relations move in between statement items and edges (docs/building-lore/utopia-edge-switchover.md): one group of relations, one state at a time. `validated_by` and `violated_by` are one group, as they always stand together. Forward, `covers` goes first; back, it goes last, so the outcomes are never ahead of it.

import {
  EDGE_STATES,
  stateOf,
  type EdgeState,
  type EdgeStates,
} from "@re-cinq/lore-shared/utopia/edge-phases.js";

/** A relation that may be an edge: the ones a repository's states can name. */
export type EdgeRelation = keyof EdgeStates;

/** Relations that move together, and which pushes of the repository carry them: a test report, the documents, or both. */
export interface RelationGroup {
  relations: readonly EdgeRelation[];
  coverage: boolean;
  docs: boolean;
}

export const GROUPS: readonly RelationGroup[] = [
  { relations: ["covers"], coverage: true, docs: false },
  { relations: ["validated_by", "violated_by"], coverage: true, docs: true },
  { relations: ["implemented_by"], coverage: false, docs: true },
  { relations: ["decided_by"], coverage: false, docs: true },
];

/** One group's next state on its way to the target. */
export interface Move {
  group: RelationGroup;
  from: EdgeState;
  to: EdgeState;
}

/** The next move towards the target, or none once every relation stands there: a group that goes back moves first, the last group first, then a group that goes forward, `covers` first. Back, every group leaves `writing` and `edges` before one reaches `statements`: that last step waits for every set of the repository, and a set Utopia refuses for good is open until its own group stops writing it. */
export function nextMove(states: EdgeStates, target: EdgeStates): Move | null {
  const moves = GROUPS.flatMap((group) => moveOf(group, states, target));
  const back = moves.filter(goesBack);

  return (
    back.filter(abandonsEdges).at(-1) ?? back.at(-1) ?? moves.at(0) ?? null
  );
}

function goesBack(move: Move): boolean {
  return rank(move.to) < rank(move.from);
}

/** Whether a move takes a group back out of a state in which its links are written as edges: what was still to be written under that state is not waited for, as the move's own state has every file written again. */
export function abandonsEdges(move: Move): boolean {
  return goesBack(move) && writtenAsEdges(move.from);
}

function writtenAsEdges(state: EdgeState): boolean {
  return state === "writing" || state === "edges";
}

function moveOf(
  group: RelationGroup,
  states: EdgeStates,
  target: EdgeStates,
): Move[] {
  const from = stateOf(states, group.relations[0]);
  const goal = stateOf(target, group.relations[0]);

  return from === goal ? [] : [{ group, from, to: stepTowards(from, goal) }];
}

/** Forward one state at a time. Back, `edges` and `writing` go to `draining` at once, unless `writing` is the goal: nothing is gained by writing edges the reads no longer follow. */
function stepTowards(from: EdgeState, goal: EdgeState): EdgeState {
  if (rank(goal) > rank(from)) {
    return EDGE_STATES[rank(from) + 1];
  }

  if (from === "draining") {
    return "statements";
  }

  return goal === "writing" ? "writing" : "draining";
}

function rank(state: EdgeState): number {
  return EDGE_STATES.indexOf(state);
}

/** The states after a move: every relation of its group at the move's state, the others as they stand; a relation back at `statements` is no longer named. */
export function statesAfter(states: EdgeStates, move: Move): EdgeStates {
  const moved = Object.fromEntries(
    relationsOf(move).map((relation) => [relation, move.to]),
  );
  const next = { ...states, ...moved };

  return Object.fromEntries(
    Object.entries(next).filter(([, state]) => state !== "statements"),
  );
}

/** Whether the files written before a move must be written again after it: not when only the reads move (`writing` to `edges` and back), as the writes are the same under both. */
export function owesPush(move: Move): boolean {
  return !(writtenAsEdges(move.from) && writtenAsEdges(move.to));
}

/** Whether a move leaves no relation of the repository off `statements`: the last step of the way back. */
export function leavesAllStatements(states: EdgeStates, move: Move): boolean {
  return Object.keys(statesAfter(states, move)).length === 0;
}

/** A move in words, e.g. `validated_by, violated_by: draining → writing`. */
export function moveWords(move: Move): string {
  return `${namesOf(move)}: ${move.from} → ${move.to}`;
}

/** The relations a move takes along. */
export function relationsOf({ group }: Move): readonly EdgeRelation[] {
  return group.relations;
}

/** The relations of a move as one reads them, e.g. `validated_by, violated_by`. */
export function namesOf(move: Move): string {
  return relationsOf(move).join(", ");
}
