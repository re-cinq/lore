import { describe, it, expect } from "vitest";
import { codeReadsFromEdges, parseEdgePhases } from "./edge-phases.js";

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

  it("answers the code reads from edges only once every relation they follow is an edge, at the file-lines level", () => {
    const all = parseEdgePhases(
      "covers:edges,validated_by:edges,violated_by:edges,implemented_by:edges",
    );

    expect([
      codeReadsFromEdges(all, "file-lines"),
      codeReadsFromEdges(all, "definitions"),
      codeReadsFromEdges(parseEdgePhases("covers:edges"), "file-lines"),
    ]).toEqual([true, false, false]);
  });
});
