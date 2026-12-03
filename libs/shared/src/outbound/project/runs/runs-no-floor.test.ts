import { describe, expect, it } from "vitest";
import { NO_FLOOR_RUNS_DETAIL, noFloorRuns } from "./runs-no-floor.js";

describe("noFloorRuns", () => {
  it("refuses to store plan.md, naming the floor settings it lacks", async () => {
    await expect(
      noFloorRuns.blobs.put(
        new TextEncoder().encode("# Plan p1"),
        "text/markdown",
      ),
    ).rejects.toThrow(new Error(NO_FLOOR_RUNS_DETAIL));
  });
});
