import { describe, expect, it } from "vitest";
import { runNamedBy } from "./static-auth-use.js";

const RUN = "3f2b8c1e-5a4d-4c6b-9e7f-0a1b2c3d4e5f";

describe("runNamedBy", () => {
  it("names the run only when X-Lore-Run-Id is a UUID", () => {
    expect([
      runNamedBy({ "x-lore-run-id": RUN }),
      runNamedBy({}),
      runNamedBy({ "x-lore-run-id": "not-a-uuid" }),
      runNamedBy({ "x-lore-run-id": [RUN, RUN] }),
    ]).toEqual([RUN, "none", "none", "none"]);
  });

  it("accepts an uppercase UUID as a named run", () => {
    expect(runNamedBy({ "x-lore-run-id": RUN.toUpperCase() })).toBe(
      RUN.toUpperCase(),
    );
  });
});
