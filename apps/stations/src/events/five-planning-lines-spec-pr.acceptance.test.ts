import { describe, expect, it } from "vitest";
import {
  planRun,
  planVisit,
  recordedPlanFloor,
} from "@re-cinq/lore-shared/floor/recorded-plan-floor.js";
import type { RecordedFloor } from "@re-cinq/lore-shared/floor/recorded-floor.js";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { floorPlanHandlers } from "./floor-plan-handlers.js";

const SUCCESS = { outcome: "success" };
const SPEC_PR_URL = "https://github.com/re-cinq/lore/pull/12";

function planFloorOf(floor: RecordedFloor["floor"]) {
  return {
    ...floor,
    runsOf: async (repo: string) => new FloorRuns(repo, floor),
  };
}

describe("Spec PR merge resumes plan-approve and legacy feature-planning (Scenario 6)", () => {
  it.extend({ spec: "specs/7-feature-planning/spec.md#Scenario-6" })(
    "reports success to the parked merged visit on a plan-approve run when its spec PR merges",
    async () => {
      const recorded = recordedPlanFloor({
        runs: [planRun({ id: "run-approve", lineId: "plan-approve" })],
        visits: {
          "run-approve": [
            planVisit("open-spec-pr", {
              outcome: "success",
              produced: { pr_url: SPEC_PR_URL },
            }),
            planVisit("merged", null, {
              id: "visit-approve-merged",
              runId: "run-approve",
            }),
          ],
        },
      });
      const handlers = floorPlanHandlers({
        floor: () => planFloorOf(recorded.floor),
      });

      await handlers.get("github.pull_request.closed")!({
        repo: "re-cinq/lore",
        pr_number: 12,
        merged: true,
        base_ref: "main",
      });

      expect(
        recorded.requests.filter((request) => request.method === "POST"),
      ).toEqual([
        {
          method: "POST",
          path: "/events",
          body: {
            name: "station_run.reported",
            payload: {
              visitId: "visit-approve-merged",
              worker: "lore",
              report: SUCCESS,
            },
            dedupeKey: "station_run.reported:visit-approve-merged",
          },
        },
      ]);
    },
  );
});
