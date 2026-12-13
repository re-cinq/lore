import { describe, it, expect } from "vitest";
import {
  edgeStatesOf,
  heldEdgeStatesOf,
  parseEdgePhases,
  parseEdgeStates,
  readsFromEdges,
  writePhasesOf,
} from "./edge-phases.js";

describe("where each relation stands on its way to edges", () => {
  it("reads each named relation's phase and leaves every other relation in the items", () => {
    expect([
      ...parseEdgePhases(" covers:edges , validated_by:drain ,"),
    ]).toEqual([
      ["covers", "edges"],
      ["validated_by", "drain"],
    ]);
  });

  it("stops the boot on a relation that may not be an edge or a phase that is none, naming it", () => {
    const refusal = (setting: string) => {
      try {
        parseEdgePhases(setting);

        return null;
      } catch (failure) {
        return (failure as Error).message;
      }
    };

    expect([refusal("references:edges"), refusal("covers:on")]).toEqual([
      expect.stringMatching(/references may not be written as edges/),
      expect.stringMatching(/covers:on names no phase/),
    ]);
  });

  it("reads a relation from edges only at edges and at the file-lines level, and from the items while it is writing", () => {
    const states = { covers: "edges", validated_by: "writing" } as const;

    expect([
      readsFromEdges(states, "covers", "file-lines"),
      readsFromEdges(states, "covers", "definitions"),
      readsFromEdges(states, "validated_by", "file-lines"),
      readsFromEdges(states, "implemented_by", "file-lines"),
    ]).toEqual([true, false, false, false]);
  });

  it("writes a draining relation as drained and a writing or edges one as edges, and leaves a relation at statements unnamed", () => {
    expect([
      ...writePhasesOf({
        covers: "edges",
        validated_by: "writing",
        violated_by: "writing",
        implemented_by: "draining",
        decided_by: "statements",
      }),
    ]).toEqual([
      ["covers", "edges"],
      ["validated_by", "edges"],
      ["violated_by", "edges"],
      ["implemented_by", "drain"],
    ]);
  });

  it("refuses the outcomes apart, an outcome ahead of covers, a state that is none and a relation that may not be an edge, naming each", () => {
    expect([
      parseEdgeStates({ covers: "edges", validated_by: "edges" }),
      parseEdgeStates({ validated_by: "writing", violated_by: "writing" }),
      parseEdgeStates({ covers: "on", contains: "edges" }),
      parseEdgeStates({
        covers: "edges",
        validated_by: "writing",
        violated_by: "writing",
      }),
    ]).toEqual([
      {
        problem:
          "validated_by (edges) and violated_by (statements) move together",
      },
      {
        problem:
          "validated_by (writing) is ahead of covers (statements); violated_by (writing) is ahead of covers (statements)",
      },
      {
        problem:
          "covers: on is no state; it is one of statements, draining, writing, edges; contains may not be an edge; it is one of covers, validated_by, violated_by, implemented_by, decided_by",
      },
      {
        states: {
          covers: "edges",
          validated_by: "writing",
          violated_by: "writing",
        },
      },
    ]);
  });

  it("reads a repo whose stored states are impossible as all statements and reports the problem once", () => {
    const reported: string[] = [];
    const states = edgeStatesOf({ violated_by: "edges" }, (problem) =>
      reported.push(problem),
    );

    expect({ states, phases: writePhasesOf(states).size, reported }).toEqual({
      states: {},
      phases: 0,
      reported: [
        "validated_by (statements) and violated_by (edges) move together; violated_by (edges) is ahead of covers (statements)",
      ],
    });
  });

  it("names a stored state that is no string by its type, so even a value whose text cannot be made reads as all statements", () => {
    const reported: string[] = [];
    const hostile = { toString: 1 };
    const states = edgeStatesOf({ covers: hostile }, (problem) =>
      reported.push(problem),
    );

    expect({ states, reported }).toEqual({
      states: {},
      reported: [
        "covers: a object is no state; it is one of statements, draining, writing, edges",
      ],
    });
  });

  it("checks the order only once every entry is a known relation at a known state, so a bad outcome value is named alone", () => {
    const reported: string[] = [];
    const states = edgeStatesOf({ validated_by: { toString: 1 } }, (problem) =>
      reported.push(problem),
    );

    expect({ states, reported }).toEqual({
      states: {},
      reported: [
        "validated_by: a object is no state; it is one of statements, draining, writing, edges",
      ],
    });
  });

  it("reads the rows of two repositories named apart only in case as all statements and reports it once, and the one row of a repository as its states", () => {
    const reported: string[] = [];
    const report = (problem: string) => reported.push(problem);

    expect({
      ambiguous: heldEdgeStatesOf(
        [{ states: { covers: "edges" } }, { states: { covers: "writing" } }],
        report,
      ),
      one: heldEdgeStatesOf([{ states: { covers: "edges" } }], report),
      none: heldEdgeStatesOf([], report),
      reported,
    }).toEqual({
      ambiguous: {},
      one: { covers: "edges" },
      none: {},
      reported: ["2 repositories have this name apart only in case"],
    });
  });
});
