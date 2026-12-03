import { describe, expect, it } from "vitest";
import { NO_FLOOR_RUNS_DETAIL, noFloorRuns } from "./runs-no-floor.js";

describe("noFloorRuns", () => {
  it("refuses to store plan.md, naming the floor settings it lacks", async () => {
    await expect(
      noFloorRuns.blobs.put(
        new TextEncoder().encode("# Plan p1"),
        "text/markdown",
      ),
    ).rejects.toMatchObject({
      message: NO_FLOOR_RUNS_DETAIL,
      output: { statusCode: 503 },
    });
  });

  it("refuses re-cinq/lore's costs with 503, the status of a deployment given no floor", async () => {
    await expect(
      noFloorRuns.costs.summary({ repo: "github.com/re-cinq/lore" }, "station"),
    ).rejects.toMatchObject({
      message: NO_FLOOR_RUNS_DETAIL,
      output: { statusCode: 503 },
    });
  });
});
