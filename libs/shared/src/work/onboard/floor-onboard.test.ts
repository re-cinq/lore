import { describe, expect, it } from "vitest";
import {
  PLAN_BLOB_HASH,
  recordedPlanFloor,
} from "../../outbound/floor/recorded-plan-floor.js";
import { FloorRuns } from "../../outbound/project/runs/runs.js";
import { onboardBranchOf, startOnboardRun } from "./floor-onboard.js";

const TASK_ID = "1234abcd-0000-4000-8000-000000000000";

function onboardFloorOf(floor: ReturnType<typeof recordedPlanFloor>["floor"]) {
  return {
    runsOf: async (repo: string) => new FloorRuns(repo, floor),
    blobs: floor.blobs,
  };
}

describe("onboardBranchOf", () => {
  it("names the branch lore/onboard/1234abcd for task 1234abcd-…", () => {
    expect(onboardBranchOf(TASK_ID)).toBe("lore/onboard/1234abcd");
  });
});

describe("startOnboardRun", () => {
  it("starts the onboard line for github.com/re-cinq/app on the branch, the task and the stored ticket", async () => {
    const { floor, requests } = recordedPlanFloor();

    await startOnboardRun(onboardFloorOf(floor), {
      repo: "re-cinq/App",
      branch: "lore/onboard/1234abcd",
      taskId: TASK_ID,
      ticket: "# Onboard re-cinq/App",
      startedBy: "person:123",
    });

    expect(requests.at(-1)).toEqual({
      method: "POST",
      path: "/assembly-lines/onboard/start",
      body: {
        repo: "github.com/re-cinq/app",
        startItems: {
          repo: {
            kind: "git",
            ref: "github.com/re-cinq/app@lore/onboard/1234abcd",
            by: "lore",
          },
          task_id: { kind: "value", ref: TASK_ID, by: "lore" },
          ticket: { kind: "file", ref: PLAN_BLOB_HASH, by: "lore" },
          started_by: { kind: "value", ref: "person:123", by: "lore" },
        },
      },
    });
  });

  it("carries whether the request decided this is a first onboarding, as the item first_onboarding, true for a first onboarding and false for an Update setup", async () => {
    const carried: unknown[] = [];

    for (const first of [true, false]) {
      const { floor, requests } = recordedPlanFloor();

      await startOnboardRun(onboardFloorOf(floor), {
        repo: "re-cinq/app",
        branch: "lore/onboard/1234abcd",
        taskId: TASK_ID,
        ticket: "# Onboard re-cinq/app",
        startedBy: "schedule",
        first,
      });
      carried.push(
        (
          requests.at(-1)?.body as {
            startItems: Record<string, unknown>;
          }
        ).startItems.first_onboarding,
      );
    }

    expect(carried).toEqual([
      { kind: "value", ref: "true", by: "lore" },
      { kind: "value", ref: "false", by: "lore" },
    ]);
  });

  it("answers the id of the run it started", async () => {
    const { floor } = recordedPlanFloor();

    expect(
      await startOnboardRun(onboardFloorOf(floor), {
        repo: "re-cinq/app",
        branch: "lore/onboard/1234abcd",
        taskId: TASK_ID,
        ticket: "ticket",
        startedBy: "person:123",
      }),
    ).toBe("run-new");
  });

  it("hands the person's token to the run as a credential file item", async () => {
    const { floor, requests } = recordedPlanFloor();

    await startOnboardRun(onboardFloorOf(floor), {
      repo: "re-cinq/app",
      branch: "lore/onboard/1234abcd",
      taskId: TASK_ID,
      ticket: "ticket",
      startedBy: "person:123",
      credential: "ghu_person",
    });

    expect(
      (requests.at(-1)?.body as { startItems: Record<string, unknown> })
        .startItems.credential,
    ).toEqual({ kind: "file", ref: PLAN_BLOB_HASH, by: "lore" });
  });
});
