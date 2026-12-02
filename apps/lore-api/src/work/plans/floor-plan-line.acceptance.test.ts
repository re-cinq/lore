import { describe, expect, it } from "vitest";
import type { Report } from "@re-cinq/floor-client";
import {
  planRun,
  planVisit,
  recordedPlanFloor,
} from "@re-cinq/lore-shared/floor/recorded-plan-floor.js";
import type { FloorRequest } from "@re-cinq/lore-shared/floor/recorded-floor.js";
import { specBranchOf } from "@re-cinq/lore-shared/feature-planning/spec-branch.js";
import { startFloorSpecWork, type FloorPlanDeps } from "./floor-plan-line.js";
import { planFloorOf } from "./plan-floor.js";
import { SPEC_WORK_RUNNING } from "./planning-line.js";

const APPROVED = {
  id: "p1",
  repo: "re-cinq/lore",
  title: "Faster checkout",
  status: "approved",
};
const MARKDOWN = "# Faster checkout\n\nCheckout is slow.\n";
const BRIEF = 'Draft the plan "Widget" in plan.md.';
const SUCCESS: Report = { outcome: "success" };

function sceneWithOpenSpecRun(runId: string) {
  const recorded = recordedPlanFloor({
    runs: [planRun({ id: runId })],
    visits: {
      [runId]: [
        planVisit("author", SUCCESS, { runId }),
        planVisit("write", null, { runId }),
      ],
    },
  });
  const deps: FloorPlanDeps = {
    floor: planFloorOf(recorded.floor),
    specBranch: async (plan) => specBranchOf(plan),
    baseBranch: () => Promise.resolve("main"),
    specPrState: async () => null,
    pulls: {
      listReviewThreads: async () => [],
      listComments: async () => [],
      listReviews: async () => [],
    },
    savedStory: async () => undefined,
    recordRefineAsk: async () => undefined,
  };

  return { deps, requests: recorded.requests };
}

function posts(requests: FloorRequest[]): FloorRequest[] {
  return requests.filter((request) => request.method === "POST");
}

describe("startFloorSpecWork", () => {
  it("refuses a duplicate spec-work start with 409 carrying the in-flight run id under both runId and run_id", async () => {
    const { deps, requests } = sceneWithOpenSpecRun("run-in-flight");

    await expect(
      startFloorSpecWork(deps, {
        plan: APPROVED,
        planMarkdown: MARKDOWN,
        brief: BRIEF,
      }),
    ).rejects.toMatchObject({
      output: {
        statusCode: 409,
        payload: {
          error: SPEC_WORK_RUNNING,
          runId: "run-in-flight",
          run_id: "run-in-flight",
        },
      },
    });
    expect(posts(requests)).toEqual([]);
  });
});
