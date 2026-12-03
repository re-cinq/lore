import { describe, it, expect } from "vitest";
import { FloorRuns } from "./runs.js";
import { InMemoryFloorRuns } from "./runs-memory.js";

const REVIEW_ROW = {
  key: "review",
  costUsd: 1.5,
  tokensIn: 1000,
  tokensOut: 200,
  visits: 3,
};

function spentOnBoth() {
  const floor = new InMemoryFloorRuns();

  floor.spent("github.com/re-cinq/lore", REVIEW_ROW);
  floor.spent("github.com/re-cinq/other", { ...REVIEW_ROW, key: "tdd" });

  return floor;
}

describe("the costs of re-cinq/lore's runs", () => {
  it("answers re-cinq/lore's review row only, though re-cinq/other spent on tdd", async () => {
    const runs = new FloorRuns("re-cinq/lore", spentOnBoth());

    const rows = await runs.costs({ since: "2026-11-03T00:00:00Z" }, "station");

    expect(rows).toMatchObject([REVIEW_ROW]);
  });

  it("answers re-cinq/lore's review row when the filter handed in names re-cinq/other", async () => {
    const runs = new FloorRuns("re-cinq/lore", spentOnBoth());
    const naming = {
      since: "2026-11-03T00:00:00Z",
      repo: "github.com/re-cinq/other",
    };

    const rows = await runs.costs(naming, "station");

    expect(rows.map((row) => row.key)).toEqual(["review"]);
  });

  it("answers no rows for re-cinq/new, whose runs spent nothing", async () => {
    const runs = new FloorRuns("re-cinq/new", spentOnBoth());

    expect(await runs.costs({}, "station")).toEqual([]);
  });

  it("answers both repositories' rows when the floor is asked for no repository", async () => {
    const rows = await spentOnBoth().costs.summary(
      { since: "2026-11-03T00:00:00Z" },
      "station",
    );

    expect(rows.map((row) => row.key)).toEqual(["review", "tdd"]);
  });

  it("answers no row spent on 2026-11-10 when asked until 2026-11-10", async () => {
    const floor = new InMemoryFloorRuns();

    floor.spent(
      "github.com/re-cinq/lore",
      REVIEW_ROW,
      new Date("2026-11-10T00:00:00Z"),
    );

    expect(
      await floor.costs.summary({ until: "2026-11-10T00:00:00Z" }, "station"),
    ).toEqual([]);
  });
});
