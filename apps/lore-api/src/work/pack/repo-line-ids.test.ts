import { describe, expect, it } from "vitest";
import { inAnyScope, ownLineFloorId } from "./repo-line-ids.js";

describe("ownLineFloorId", () => {
  it("answers acme-widgets-triage-experiment for the short name triage-experiment of acme/widgets", () => {
    expect(
      ownLineFloorId(
        "acme/widgets",
        ["triage-experiment"],
        "triage-experiment",
      ),
    ).toBe("acme-widgets-triage-experiment");
  });

  it("answers the same floor id for the full floor id", () => {
    expect(
      ownLineFloorId(
        "acme/widgets",
        ["triage-experiment"],
        "acme-widgets-triage-experiment",
      ),
    ).toBe("acme-widgets-triage-experiment");
  });

  it("answers null for the id of a line the repository's sync does not list", () => {
    expect(
      ownLineFloorId(
        "acme/widgets",
        ["triage-experiment"],
        "acme-gadgets-triage-experiment",
      ),
    ).toBeNull();
  });
});

describe("inAnyScope", () => {
  it("is true for acme-gadgets-triage-experiment in the scope acme-gadgets", () => {
    expect(
      inAnyScope("acme-gadgets-triage-experiment", [
        "acme-widgets",
        "acme-gadgets",
      ]),
    ).toBe(true);
  });

  it("is false for the shipped line code-review, whatever the scopes", () => {
    expect(inAnyScope("code-review", ["acme-widgets"])).toBe(false);
  });

  it("is false for acme-widgetsx-line in the scope acme-widgets", () => {
    expect(inAnyScope("acme-widgetsx-line", ["acme-widgets"])).toBe(false);
  });
});
