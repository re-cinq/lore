import { describe, expect, it } from "vitest";
import { FloorRuns } from "./runs.js";
import { InMemoryFloorRuns } from "./runs-memory.js";

const REPO = "re-cinq/lore";

describe("InMemoryFloorRuns", () => {
  it("refuses to run review of re-cinq/lore's run again with 404, holding no line version for it", async () => {
    const floor = new InMemoryFloorRuns();
    const runs = new FloorRuns(REPO, floor);
    const { run } = await runs.start("code-review", {
      startItems: { started_by: { kind: "value", ref: "gedaiu", by: "lore" } },
    });

    await expect(
      runs.retryStation({ runId: run.id, nodeId: "review", actor: "gedaiu" }),
    ).rejects.toMatchObject({
      status: 404,
      message: `the floor has no line code-review@${run.lineHash}`,
    });
  });

  it("refuses to post or read an event, holding none", async () => {
    const { events } = new InMemoryFloorRuns();
    const refusal = new Error("the in-memory floor holds no events");

    await expect(
      Promise.allSettled([
        events.post({ name: "node.review.start", payload: {} }),
        events.get("event-1"),
      ]),
    ).resolves.toEqual([
      { status: "rejected", reason: refusal },
      { status: "rejected", reason: refusal },
    ]);
  });

  it("lists the review visit seeded for run-1 and none for run-2, which nobody visited", async () => {
    const floor = new InMemoryFloorRuns();

    floor.visit("run-1", [{ nodeId: "review" }]);

    expect([
      await floor.stationRuns.list({ run: "run-1" }),
      await floor.stationRuns.list({ run: "run-2" }),
    ]).toEqual([[{ nodeId: "review" }], []]);
  });
});
