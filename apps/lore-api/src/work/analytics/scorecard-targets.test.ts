import { describe, expect, it } from "vitest";
import { withGivenTarget } from "./scorecard-targets.js";

const GATE_TARGET = "> 80%";

describe("withGivenTarget", () => {
  it.each([
    [
      "plan_gate",
      GATE_TARGET,
      "Plans approved without a validate finding left to fix and without being reopened.",
    ],
    [
      "spec_gate",
      GATE_TARGET,
      "Spec pull requests merged without the spec writer stopping for a person and without a request for changes.",
    ],
    [
      "quality",
      "> 70%",
      "Merged loop tickets that passed first time: one run, no test-review send-back, no CI fix, no review fix, no request for changes.",
    ],
    [
      "security_gate",
      GATE_TARGET,
      "Merged loop pull requests whose security checks were green on the first push.",
    ],
  ])("attaches target and definition to %s", (id, target, definition) => {
    expect(withGivenTarget({ id, status: "live", value: 0.5 })).toEqual({
      id,
      status: "live",
      value: 0.5,
      target,
      definition,
    });
  });

  it.each([
    ["straight_through", ">= 40%"],
    ["lead_time", "1 week, idea to production"],
  ])("attaches only a target to %s", (id, target) => {
    const tile = withGivenTarget({ id, status: "not_measured" });

    expect(tile.target).toBe(target);
    expect(tile).not.toHaveProperty("definition");
  });

  it("returns a tile outside the table unchanged", () => {
    const tile = { id: "cost", status: "live" as const, value: 3 };

    expect(withGivenTarget(tile)).toEqual(tile);
  });

  it("gives the same target at different values", () => {
    const at = (value: number) =>
      withGivenTarget({ id: "quality", status: "live", value }).target;

    expect(at(0.1)).toBe(at(0.99));
  });
});
