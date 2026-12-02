import { describe, expect, it } from "vitest";
import type { PlanMeta } from "@re-cinq/planning-document";
import {
  planRun,
  planVisit,
  recordedPlanFloor,
  type PlanFloorScene,
} from "../../floor/recorded-plan-floor.js";
import { FloorRuns } from "../runs/runs.js";
import { InMemoryPlanRecords } from "./plan-records-memory.js";
import { Plans } from "./plans.js";

const REPO = "re-cinq/lore";

function plan(id: string, repo: string, updatedAt: string): PlanMeta {
  return {
    schemaVersion: 1,
    id,
    repo,
    type: "feature",
    templateVersion: 1,
    title: `Plan ${id}`,
    status: "draft",
    approval: null,
    version: 1,
    createdBy: "gedaiu",
    updatedAt,
  };
}

const P1 = plan("p1", REPO, "2026-12-01T10:00:00.000Z");
const P2 = plan("p2", REPO, "2026-12-02T10:00:00.000Z");
const OTHER = plan("p9", "re-cinq/other", "2026-12-02T11:00:00.000Z");

function scene(floorScene: PlanFloorScene = {}) {
  const records = new InMemoryPlanRecords([P1, P2, OTHER]);
  const { floor } = recordedPlanFloor(floorScene);
  const plans = new Plans(REPO, {
    records,
    runs: new FloorRuns(REPO, floor),
    stationRuns: floor.stationRuns,
  });

  return { records, plans };
}

describe("Plans", () => {
  it("lists re-cinq/lore's plans p2 then p1, newest first, and not re-cinq/other's p9", async () => {
    const { plans } = scene();

    expect((await plans.list()).map(({ id }) => id)).toEqual(["p2", "p1"]);
  });

  it("answers re-cinq/lore's plan p1", async () => {
    const { plans } = scene();

    expect(await plans.get("p1")).toEqual(P1);
  });

  it("answers null for p9, a plan of re-cinq/other", async () => {
    const { plans } = scene();

    expect(await plans.get("p9")).toBeNull();
  });

  it("deletes re-cinq/lore's plan p1, answering it, and keeps p2", async () => {
    const { plans, records } = scene();

    expect({
      deleted: await plans.delete("p1"),
      left: records.plans,
    }).toEqual({ deleted: P1, left: [P2, OTHER] });
  });

  it("deletes nothing for p9, a plan of re-cinq/other, answering null, and keeps it", async () => {
    const { plans, records } = scene();

    expect({
      deleted: await plans.delete("p9"),
      left: records.plans,
    }).toEqual({ deleted: null, left: [P1, P2, OTHER] });
  });

  it("answers null to deleting p1 a second time", async () => {
    const { plans } = scene();

    await plans.delete("p1");

    expect(await plans.delete("p1")).toBeNull();
  });

  it("answers p1's open planning run parked on author", async () => {
    const { plans } = scene({
      runs: [planRun()],
      visits: {
        "run-open": [
          planVisit("analyze", { outcome: "success" }),
          planVisit("author", null),
        ],
      },
    });

    expect(await plans.currentRun("p1")).toMatchObject({
      lineId: "run-open",
      status: "open",
      open: "author",
      parkedAuthor: { nodeId: "author", visitId: "visit-author" },
    });
  });

  it("answers null for p1 before any planning run started", async () => {
    const { plans } = scene({ runs: [] });

    expect(await plans.currentRun("p1")).toBeNull();
  });
});
