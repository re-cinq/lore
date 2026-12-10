import { describe, expect, it } from "vitest";
import {
  recordedFloor,
  type FloorRequest,
} from "@re-cinq/lore-shared/floor/recorded-floor.js";
import { FLOOR_RUN } from "./floor-run.fixtures.js";
import { runBag } from "./floor-run-bag.js";

const HASH = `sha256-${"a".repeat(64)}`;
const BAG = {
  issue: { kind: "file", ref: HASH, by: "lore" },
  target: {
    kind: "git",
    ref: "github.com/re-cinq/lore@fix/login",
    by: "lore",
    sha: "9f2c1d4",
  },
  task_id: { kind: "value", ref: "task-1", by: "lore" },
} as const;

const PAYMENTS_RUN = {
  ...FLOOR_RUN,
  id: "run-1",
  lineId: "handover",
  repo: "github.com/acme/payments",
  outcome: "success",
  reason: null,
};

function floorHolding(run: typeof FLOOR_RUN) {
  return recordedFloor((request: FloorRequest) =>
    request.path === "/assembly-runs/run-1" ? { run, bag: BAG } : undefined,
  ).floor;
}

describe("runBag", () => {
  it("answers run-1's facts and every item in its bag, kind, ref, author and sha", async () => {
    expect(await runBag(floorHolding(PAYMENTS_RUN), "run-1")).toEqual({
      run: {
        id: "run-1",
        repo: "acme/payments",
        lineId: "handover",
        outcome: "success",
        reason: null,
      },
      bag: BAG,
    });
  });

  it("answers repo null for a run without a repo", async () => {
    const found = await runBag(
      floorHolding({ ...PAYMENTS_RUN, repo: null }),
      "run-1",
    );

    expect(found?.run.repo).toBeNull();
  });

  it("answers null for a run the floor does not have", async () => {
    expect(await runBag(floorHolding(PAYMENTS_RUN), "run-9")).toBeNull();
  });
});
