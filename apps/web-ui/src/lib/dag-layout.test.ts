import { describe, it, expect } from "vitest";
import { layerByLongestPath } from "./dag-layout";
import {
  implementationDefinition,
  codeReviewDefinition,
} from "./definition-fixtures";
import type { AssemblyLineDefinition } from "./assembly-line-definition";

const twoNodeLine: AssemblyLineDefinition = {
  name: "degenerate",
  description: "Two nodes, one edge.",
  version: 1,
  entry: "detect",
  exit: "done",
  nodes: [
    { id: "detect", type: "detect" },
    { id: "done", type: "retrospective" },
  ],
  edges: [{ from: "detect", to: "done", on: "success" }],
};

describe("layerByLongestPath", () => {
  it("assigns layer 0 to implement and layer 5 to done for implementation", () => {
    const layers = layerByLongestPath(implementationDefinition);

    expect(Object.fromEntries(layers)).toEqual({
      implement: 0,
      validate: 1,
      push: 2,
      review: 3,
      address: 4,
      retrospective: 4,
      done: 5,
    });
  });

  it("ignores the implement-to-implement self-loop when assigning layers", () => {
    expect(layerByLongestPath(implementationDefinition).get("implement")).toBe(
      0,
    );
  });

  it("assigns layer 1 to the successor in a two-node line", () => {
    const layers = layerByLongestPath(twoNodeLine);

    expect(Object.fromEntries(layers)).toEqual({ detect: 0, done: 1 });
  });

  it("assigns layer 1 to every parallel-edge successor in code-review", () => {
    expect(
      Object.fromEntries(layerByLongestPath(codeReviewDefinition)),
    ).toEqual({ review: 0, done: 1 });
  });
});
