import { describe, expect, it } from "vitest";
import { repositoryMovesOn } from "./repository-moves.js";

describe("repositoryMovesOn", () => {
  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-242",
  })("is on only for the exact value true", () => {
    const on = (value?: string) =>
      repositoryMovesOn({ LORE_REPOSITORY_MOVES: value });

    expect([
      on(),
      on(""),
      on("false"),
      on("TRUE"),
      on(" true"),
      on("true"),
    ]).toEqual([false, false, false, false, false, true]);
  });
});
