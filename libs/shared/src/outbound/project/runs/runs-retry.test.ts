import { describe, expect, it } from "vitest";
import { recordedFloor } from "../../floor/recorded-floor.js";
import {
  ACKED,
  FLOOR_RUN,
  LINE,
  POSTED,
} from "../../floor/floor-run.fixtures.js";
import { FloorRuns } from "./runs.js";

const FAST = { pollMs: 1, budgetMs: 1, sleep: () => Promise.resolve() };

function floorOfRun1() {
  return recordedFloor((request) => {
    const answers: Record<string, unknown> = {
      "/assembly-runs/run-1": { run: FLOOR_RUN, bag: {} },
      "/assembly-lines/code-review/versions/hash-1": { body: LINE },
      "/events": POSTED,
      "/events/event-7": ACKED,
    };

    return answers[request.path] ?? null;
  });
}

describe("FloorRuns.retryStation", () => {
  it("runs node post-review of re-cinq/lore's run-1 again, asked by gedaiu, and answers it taken", async () => {
    const { floor, requests } = floorOfRun1();

    expect(
      await new FloorRuns("re-cinq/lore", floor).retryStation(
        { runId: "run-1", nodeId: "post-review", actor: "gedaiu" },
        FAST,
      ),
    ).toEqual({ runId: "run-1", pending: false });
    expect(requests.find((request) => request.method === "POST")).toMatchObject(
      {
        path: "/events",
        body: {
          name: "manual.review.post",
          payload: { runId: "run-1", requestedBy: "gedaiu" },
        },
      },
    );
  });

  it("refuses node post-review of run-1 from re-cinq/other with 404 and posts nothing", async () => {
    const { floor, requests } = floorOfRun1();

    await expect(
      new FloorRuns("re-cinq/other", floor).retryStation(
        { runId: "run-1", nodeId: "post-review", actor: "gedaiu" },
        FAST,
      ),
    ).rejects.toMatchObject({
      status: 404,
      message: "re-cinq/other has no run run-1",
    });
    expect(requests.filter((request) => request.method === "POST")).toEqual([]);
  });
});
