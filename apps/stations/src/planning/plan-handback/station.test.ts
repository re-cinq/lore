import { describe, expect, it } from "vitest";
import type { Tools } from "@re-cinq/floor-station";
import { planHandbackHandle, type PlanHandbackDeps } from "./station.js";
import { runCoordinates } from "../../test-helpers/brief.fixtures.js";

const PLAN_ID = "3b3a67af-1111-4a35-9d1f-8f6f0a2f4e21";

const TOOLS: Tools = {
  read: () => Promise.resolve(Buffer.from("")),
  produce: () => Promise.resolve(),
  modelCall: () => Promise.resolve(),
  start: () => Promise.reject(new Error("unexpected start")),
  signal: new AbortController().signal,
};

const brief = {
  visitId: "visit-handback",
  ...runCoordinates,
  iteration: 1,
  needs: { plan_id: PLAN_ID },
};

function scene(fails?: Error) {
  const handedBack: string[] = [];
  const deps: PlanHandbackDeps = {
    handBack: async (planId) => {
      handedBack.push(planId);

      if (fails) {
        throw fails;
      }
    },
  };

  return { handle: planHandbackHandle(deps), handedBack };
}

describe("planHandbackHandle", () => {
  it("asks lore-api to reopen plan 3b3a67af and reports success", async () => {
    const { handle, handedBack } = scene();

    expect({ report: await handle(brief, TOOLS), handedBack }).toEqual({
      report: { outcome: "success" },
      handedBack: [PLAN_ID],
    });
  });

  it("fails the visit with lore-api's message when the reopen is refused", async () => {
    const { handle } = scene(
      new Error("POST /api/plans/p1/author-waiting failed: 404"),
    );

    expect(await handle(brief, TOOLS)).toEqual({
      outcome: "failed",
      error: "POST /api/plans/p1/author-waiting failed: 404",
    });
  });
});
