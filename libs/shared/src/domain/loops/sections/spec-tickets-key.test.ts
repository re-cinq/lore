import { describe, expect, it } from "vitest";
import { specNameOfRunKey, specTicketsKey } from "./spec-tickets-key.js";

describe("specTicketsKey", () => {
  it("joins repository, spec path and merge commit", () => {
    expect(specTicketsKey("acme/widgets", "specs/a/spec.md", "abc123")).toBe(
      "acme/widgets:specs/a/spec.md@abc123",
    );
  });
});

describe("specNameOfRunKey", () => {
  it("reads widgets out of key:acme/widgets:specs/widgets/spec.md@abc123, and null out of a plan run's key", () => {
    expect([
      specNameOfRunKey("key:acme/widgets:specs/widgets/spec.md@abc123"),
      specNameOfRunKey("plan_id:p1"),
      specNameOfRunKey(null),
    ]).toEqual(["widgets", null, null]);
  });

  it("reads back widgets from the key specTicketsKey builds for specs/widgets/spec.md", () => {
    expect(
      specNameOfRunKey(
        specTicketsKey("acme/widgets", "specs/widgets/spec.md", "abc123"),
      ),
    ).toBe("widgets");
  });
});
