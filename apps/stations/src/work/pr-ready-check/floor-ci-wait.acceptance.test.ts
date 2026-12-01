import { describe, expect, it } from "vitest";
import {
  PLAN_BLOB_HASH,
  planRun,
  planVisit,
  recordedPlanFloor,
} from "@re-cinq/lore-shared/floor/recorded-plan-floor.js";
import { floorCiWaitSweep, type FloorCiWaitDeps } from "./floor-ci-wait.js";

type VisitView = ReturnType<typeof planVisit>;

const PR_URL = "https://github.com/re-cinq/app/pull/42";
const OPENED = planVisit("open-pr", {
  outcome: "success",
  produced: { pr_url: PR_URL },
});

function reportedOn(visitId: string, report: unknown) {
  return {
    method: "POST",
    path: "/events",
    body: {
      name: "station_run.reported",
      payload: { visitId, worker: "lore", report },
      dedupeKey: `station_run.reported:${visitId}`,
    },
  };
}

async function sweepWithGreen(
  visits: VisitView[],
  overrides: Partial<Pick<FloorCiWaitDeps, "judge" | "judgePr">> = {},
) {
  const recorded = recordedPlanFloor({
    runs: [
      planRun({
        id: "run-loop",
        lineId: "implementation-loop",
        repo: "github.com/re-cinq/app",
      }),
    ],
    visits: { "run-loop": visits },
  });

  await floorCiWaitSweep({
    floor: recorded.floor,
    judge: () => Promise.resolve({ outcome: "success", args: {} }),
    judgePr: () => Promise.resolve({ outcome: "success", args: {} }),
    judgeMerge: () => Promise.resolve(null),
    prState: () => Promise.resolve("open"),
    ...overrides,
  });

  return {
    events: recorded.requests.filter(
      ({ method, path }) => method === "POST" && path !== "/blobs",
    ),
    blobs: recorded.requests
      .filter(({ method, path }) => method === "POST" && path === "/blobs")
      .map((request) => String(request.body)),
  };
}

describe("floorCiWaitSweep stale round_brief clearing", () => {
  it("overwrites a stale round_brief in the floor run bag when a subsequent await-ci succeeds", async () => {
    const { events, blobs } = await sweepWithGreen([
      OPENED,
      planVisit(
        "await-ci",
        {
          outcome: "changes_requested",
          produced: {
            ci_feedback_sha: "deadbeef",
            ci_failed_checks: "lint",
            ci_failure_summary: "src/a.ts:7 no-unused-vars",
            round_brief: "blob-stale-ci",
          },
        },
        { id: "visit-await-ci-1", iteration: 1 },
      ),
      planVisit(
        "tdd-round",
        { outcome: "success" },
        { id: "visit-tdd-round-2", iteration: 2 },
      ),
      planVisit("await-ci", null, { id: "visit-await-ci-2", iteration: 2 }),
    ]);

    expect(events).toEqual([
      reportedOn("visit-await-ci-2", {
        outcome: "success",
        produced: { round_brief: PLAN_BLOB_HASH },
      }),
    ]);
    expect(blobs).toEqual([""]);
  });

  it("overwrites a stale round_brief in the floor run bag when a subsequent await-pr succeeds", async () => {
    const { events, blobs } = await sweepWithGreen([
      OPENED,
      planVisit(
        "await-pr",
        {
          outcome: "changes_requested",
          produced: { round_brief: "blob-stale-review" },
        },
        { id: "visit-await-pr-1", iteration: 1 },
      ),
      planVisit(
        "fix-ci",
        { outcome: "success" },
        { id: "visit-fix-ci-1", iteration: 1 },
      ),
      planVisit("await-pr", null, { id: "visit-await-pr-2", iteration: 2 }),
    ]);

    expect(events).toEqual([
      reportedOn("visit-await-pr-2", {
        outcome: "success",
        produced: { round_brief: PLAN_BLOB_HASH },
      }),
    ]);
    expect(blobs).toEqual([""]);
  });
});

describe("floorCiWaitSweep stale round_brief clearing refusals", () => {
  const STALE_RED_CI = planVisit(
    "await-ci",
    {
      outcome: "changes_requested",
      produced: {
        ci_feedback_sha: "deadbeef",
        ci_failed_checks: "lint",
        round_brief: "blob-stale-ci",
      },
    },
    { id: "visit-await-ci-1", iteration: 1 },
  );
  const PARKED_CI = planVisit("await-ci", null, {
    id: "visit-await-ci-2",
    iteration: 2,
  });

  function floorOf(visits: VisitView[], lineId = "implementation-loop") {
    return recordedPlanFloor({
      runs: [
        planRun({ id: "run-loop", lineId, repo: "github.com/re-cinq/app" }),
      ],
      visits: { "run-loop": visits },
    });
  }

  const GREEN = () =>
    Promise.resolve({ outcome: "success" as const, args: {} });

  it("reports nothing to the parked visit when storing the cleared brief fails, so the run does not resume on the stale brief", async () => {
    const recorded = floorOf([OPENED, STALE_RED_CI, PARKED_CI]);

    const summary = await floorCiWaitSweep({
      floor: {
        ...recorded.floor,
        blobs: { put: () => Promise.reject(new Error("blob store down")) },
      },
      judge: GREEN,
      judgePr: GREEN,
      judgeMerge: () => Promise.resolve(null),
      prState: () => Promise.resolve("open"),
    });

    expect(summary).toContain("errors 1");
    expect(
      recorded.requests.filter(
        ({ method, path }) => method === "POST" && path === "/events",
      ),
    ).toEqual([]);
  });

  it("writes no blob and reports nothing while the judge has no verdict yet, even with a stale brief in the bag", async () => {
    const recorded = floorOf([OPENED, STALE_RED_CI, PARKED_CI]);

    await floorCiWaitSweep({
      floor: recorded.floor,
      judge: () => Promise.resolve(null),
      judgePr: () => Promise.resolve(null),
      judgeMerge: () => Promise.resolve(null),
      prState: () => Promise.resolve("open"),
    });

    expect(recorded.requests.filter(({ method }) => method === "POST")).toEqual(
      [],
    );
  });

  it("does not write an empty round_brief for a green await-merge, which is outside the waits that clear a brief", async () => {
    const recorded = floorOf(
      [
        OPENED,
        STALE_RED_CI,
        planVisit("await-merge", null, {
          id: "visit-await-merge-1",
          iteration: 1,
        }),
      ],
      "auto-merge",
    );

    await floorCiWaitSweep({
      floor: recorded.floor,
      judge: GREEN,
      judgePr: GREEN,
      judgeMerge: GREEN,
      prState: () => Promise.resolve("open"),
    });

    expect(
      recorded.requests.filter(
        ({ method, path }) => method === "POST" && path === "/blobs",
      ),
    ).toEqual([]);
    expect(
      recorded.requests.filter(
        ({ method, path }) => method === "POST" && path === "/events",
      ),
    ).toEqual([reportedOn("visit-await-merge-1", { outcome: "success" })]);
  });

  it("writes no blob when the pull request was closed, even with a stale brief in the bag", async () => {
    const recorded = floorOf([OPENED, STALE_RED_CI, PARKED_CI]);

    await floorCiWaitSweep({
      floor: recorded.floor,
      judge: GREEN,
      judgePr: GREEN,
      judgeMerge: GREEN,
      prState: () => Promise.resolve("closed"),
    });

    expect(
      recorded.requests.filter(
        ({ method, path }) => method === "POST" && path === "/blobs",
      ),
    ).toEqual([]);
  });
  it("writes no blob and reports a plain failed when await-pr is blocked, even with a stale brief in the bag", async () => {
    const { events, blobs } = await sweepWithGreen(
      [
        OPENED,
        STALE_RED_CI,
        planVisit("await-pr", null, { id: "visit-await-pr-1", iteration: 1 }),
      ],
      { judgePr: () => Promise.resolve({ outcome: "failed", args: {} }) },
    );

    expect({ events, blobs }).toEqual({
      events: [reportedOn("visit-await-pr-1", { outcome: "failed" })],
      blobs: [],
    });
  });
});
