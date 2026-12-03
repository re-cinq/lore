import { describe, it, expect } from "vitest";
import { activityLine } from "./agent-activity-line";

const loopDod = {
  name: "loop-dod",
  visits: 12,
  cost_usd: 3.4,
  tokens_in: 1_200_000,
  tokens_out: 64_000,
};

const IMPLEMENTATION_LOOP_USAGE = {
  refs: {
    "loop-dod": [
      { blueprint: "implementation-loop", node_id: "dod", inherited: false },
    ],
    "loop-sync": [
      {
        blueprint: "implementation-loop",
        node_id: "sync-start",
        inherited: false,
      },
    ],
  },
};

describe("activityLine", () => {
  it("returns 12 visits · $3.40 · 1.3M tokens for loop-dod's last 30 days", () => {
    expect(
      activityLine(
        { "loop-dod": loopDod },
        "loop-dod",
        IMPLEMENTATION_LOOP_USAGE,
      ),
    ).toBe("12 visits · $3.40 · 1.3M tokens");
  });

  it("returns 1 visit when the definition's station was visited once", () => {
    expect(
      activityLine(
        { "loop-dod": { ...loopDod, visits: 1 } },
        "loop-dod",
        IMPLEMENTATION_LOOP_USAGE,
      ),
    ).toMatch(/^1 visit · /);
  });

  it("returns No visits for loop-sync, which a shipped line runs and the floor did not visit", () => {
    expect(
      activityLine(
        { "loop-dod": loopDod },
        "loop-sync",
        IMPLEMENTATION_LOOP_USAGE,
      ),
    ).toBe("No visits");
  });

  it("returns a dash for acme-review, which no shipped line maps a station to", () => {
    expect(
      activityLine(
        { "loop-dod": loopDod },
        "acme-review",
        IMPLEMENTATION_LOOP_USAGE,
      ),
    ).toBe("—");
  });

  it("returns a dash for loop-sync when the usage is unknown", () => {
    expect(activityLine({ "loop-dod": loopDod }, "loop-sync", null)).toBe("—");
  });

  it("returns a dash when the activity is unknown", () => {
    expect(activityLine(null, "loop-dod", IMPLEMENTATION_LOOP_USAGE)).toBe("—");
  });
});
