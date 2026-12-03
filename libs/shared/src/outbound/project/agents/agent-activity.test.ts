import { describe, it, expect } from "vitest";
import { activityByDefinition } from "./agent-activity.js";
import { Project } from "../lib/project.js";
import { InMemoryFloorRuns } from "../runs/runs-memory.js";
import { NO_FLOOR_RUNS_DETAIL, noFloorRuns } from "../runs/runs-no-floor.js";

const row = (key: string | null, visits: number, costUsd: number) => ({
  key,
  costUsd,
  tokensIn: visits * 100,
  tokensOut: visits * 10,
  visits,
  visitsMissingCost: 0,
  unpriced: [],
});

describe("activityByDefinition", () => {
  it("returns loop-fix-ci with 5 visits and $1.50 when its two stations report 2 and 3 visits", () => {
    const definitions = new Map([
      ["loop-fix-ci", "loop-fix-ci"],
      ["loop-fix-ci-final", "loop-fix-ci"],
      ["loop-dod", "loop-dod"],
    ]);

    expect(
      activityByDefinition(
        [
          row("loop-fix-ci", 2, 0.5),
          row("loop-fix-ci-final", 3, 1),
          row("loop-dod", 1, 0.25),
        ],
        definitions,
      ),
    ).toEqual([
      {
        name: "loop-dod",
        visits: 1,
        costUsd: 0.25,
        tokensIn: 100,
        tokensOut: 10,
      },
      {
        name: "loop-fix-ci",
        visits: 5,
        costUsd: 1.5,
        tokensIn: 500,
        tokensOut: 50,
      },
    ]);
  });

  it("returns nothing for open-pr and an unkeyed row, which no definition runs", () => {
    expect(
      activityByDefinition([row("open-pr", 4, 0), row(null, 1, 0)], new Map()),
    ).toEqual([]);
  });
});

const NOW = new Date("2026-12-03T12:00:00Z");

const REVIEW_STATIONS = new Map([
  ["review", "code-review"],
  ["recheck", "code-review"],
]);

function projectOver(fullName: string, runs: unknown) {
  return new Project(fullName, new Map([["runs", runs]]));
}

function reviewedOnBoth() {
  const floor = new InMemoryFloorRuns();

  floor.spent("github.com/re-cinq/lore", row("review", 2, 0.5));
  floor.spent("github.com/re-cinq/lore", row("recheck", 1, 0.25));
  floor.spent("github.com/re-cinq/other", row("review", 7, 3));

  return floor;
}

describe("project.agentActivity", () => {
  it("returns code-review with 3 visits and $0.75 on re-cinq/lore, leaving out re-cinq/other's 7 visits", async () => {
    const project = projectOver("re-cinq/lore", reviewedOnBoth());

    expect(await project.agentActivity.lastDays(NOW, REVIEW_STATIONS)).toEqual({
      since: "2026-11-03T12:00:00.000Z",
      activity: [
        {
          name: "code-review",
          visits: 3,
          costUsd: 0.75,
          tokensIn: 300,
          tokensOut: 30,
        },
      ],
    });
  });

  it("leaves out re-cinq/lore's review spent on 2026-11-02, a day before the 30 days began", async () => {
    const floor = new InMemoryFloorRuns();

    floor.spent(
      "github.com/re-cinq/lore",
      row("review", 4, 2),
      new Date("2026-11-02T12:00:00Z"),
    );
    const project = projectOver("re-cinq/lore", floor);

    expect(
      (await project.agentActivity.lastDays(NOW, REVIEW_STATIONS)).activity,
    ).toEqual([]);
  });

  it("returns no activity for re-cinq/new, whose runs spent nothing", async () => {
    const project = projectOver("re-cinq/new", reviewedOnBoth());

    expect(
      (await project.agentActivity.lastDays(NOW, REVIEW_STATIONS)).activity,
    ).toEqual([]);
  });

  it("refuses 503 with what to set on a deployment given no floor", async () => {
    const project = projectOver("re-cinq/lore", noFloorRuns);

    await expect(
      project.agentActivity.lastDays(NOW, REVIEW_STATIONS),
    ).rejects.toMatchObject({
      message: NO_FLOOR_RUNS_DETAIL,
      output: { statusCode: 503 },
    });
  });
});
