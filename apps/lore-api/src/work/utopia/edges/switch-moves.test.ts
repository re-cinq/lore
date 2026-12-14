import { describe, it, expect } from "vitest";
import type { EdgeStates } from "@re-cinq/lore-shared/utopia/edge-phases.js";
import {
  leavesAllStatements,
  moveWords,
  nextMove,
  owesPush,
  statesAfter,
} from "./switch-moves.js";

function wayOf(from: EdgeStates, target: EdgeStates): string[] {
  const way: string[] = [];
  let states = from;

  for (let move = nextMove(states, target); move;) {
    way.push(moveWords(move));
    states = statesAfter(states, move);
    move = nextMove(states, target);
  }

  return way;
}

describe("the order a repository's relations move in", () => {
  it("moves covers one state at a time to edges, then the two outcomes together", () => {
    expect(
      wayOf(
        {},
        { covers: "edges", validated_by: "edges", violated_by: "edges" },
      ),
    ).toEqual([
      "covers: statements → draining",
      "covers: draining → writing",
      "covers: writing → edges",
      "validated_by, violated_by: statements → draining",
      "validated_by, violated_by: draining → writing",
      "validated_by, violated_by: writing → edges",
    ]);
  });

  it("takes decided_by, implemented_by, the outcomes and then covers back to draining, and only then each to statements in that order", () => {
    const all: EdgeStates = {
      covers: "edges",
      validated_by: "edges",
      violated_by: "edges",
      implemented_by: "edges",
      decided_by: "writing",
    };

    expect(wayOf(all, {})).toEqual([
      "decided_by: writing → draining",
      "implemented_by: edges → draining",
      "validated_by, violated_by: edges → draining",
      "covers: edges → draining",
      "decided_by: draining → statements",
      "implemented_by: draining → statements",
      "validated_by, violated_by: draining → statements",
      "covers: draining → statements",
    ]);
  });

  it("takes a group back before it moves another one forward", () => {
    expect(wayOf({ implemented_by: "edges" }, { covers: "draining" })).toEqual([
      "implemented_by: edges → draining",
      "implemented_by: draining → statements",
      "covers: statements → draining",
    ]);
  });

  it("goes from edges back to writing in one step when writing is the target", () => {
    expect(wayOf({ covers: "edges" }, { covers: "writing" })).toEqual([
      "covers: edges → writing",
    ]);
  });

  it("names no move once every relation stands at its target", () => {
    expect(nextMove({ covers: "edges" }, { covers: "edges" })).toBeNull();
  });

  it("no longer names a relation that is back at statements", () => {
    const move = nextMove({ covers: "draining" }, {});

    expect(move && statesAfter({ covers: "draining" }, move)).toEqual({});
  });

  it("owes a push after every move but the one between writing and edges, where the writes stay the same", () => {
    const owed = (from: EdgeStates, target: EdgeStates) => {
      const move = nextMove(from, target);

      return move && owesPush(move);
    };

    expect([
      owed({}, { covers: "edges" }),
      owed({ covers: "draining" }, { covers: "edges" }),
      owed({ covers: "writing" }, { covers: "edges" }),
      owed({ covers: "edges" }, { covers: "writing" }),
      owed({ covers: "edges" }, {}),
      owed({ covers: "draining" }, {}),
    ]).toEqual([true, true, false, false, true, true]);
  });

  it("knows the move that leaves no relation off statements", () => {
    const last = (states: EdgeStates) => {
      const move = nextMove(states, {});

      return move && leavesAllStatements(states, move);
    };

    expect([
      last({ covers: "draining" }),
      last({ covers: "edges" }),
      last({ covers: "edges", implemented_by: "draining" }),
    ]).toEqual([true, false, false]);
  });
});
