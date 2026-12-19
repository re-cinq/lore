import { describe, expect, it } from "vitest";
import type { FloorWatch, RunView, VisitView } from "@re-cinq/floor-client";
import {
  planRun,
  planVisit,
  recordedPlanFloor,
} from "@re-cinq/lore-shared/floor/recorded-plan-floor.js";
import { controllableWatch, until } from "../floor/floor-runs-feed.fixtures.js";
import { agentShownOn, type PresenceWriter } from "./plan-agent-presence.js";
import { planAgentPresenceOn } from "./plan-agent-presence-floor.js";

function runOn(lineId: string, id = `run-${lineId}`, planId = "p1"): RunView {
  return planRun({
    id,
    lineId,
    subjectKey: `plan_id:${planId}`,
    startItems: {
      plan_id: { kind: "value", ref: planId, by: "lore" },
    },
  });
}

describe("Planning agent presence across the five planning lines (FR-18, FR-27)", () => {
  it.extend({ spec: "specs/7-feature-planning/spec.md#FR-18" })(
    "shows the planning agent on each of the five planning lines and ignores other lines",
    () => {
      const shown = [
        agentShownOn(runOn("plan-create"), [planVisit("analyze", null)]),
        agentShownOn(runOn("plan-refine"), [planVisit("analyze", null)]),
        agentShownOn(runOn("plan-validate"), [planVisit("validate", null)]),
        agentShownOn(runOn("plan-prototype"), [planVisit("sketch", null)]),
        agentShownOn(runOn("plan-approve"), [planVisit("write", null)]),
        agentShownOn(runOn("plan-approve"), [planVisit("qa-answer", null)]),
        agentShownOn(runOn("implementation-loop"), [
          planVisit("analyze", null),
        ]),
      ];

      expect(shown).toEqual([
        { planId: "p1", name: "Planning agent (writing the plan)" },
        { planId: "p1", name: "Planning agent (writing the plan)" },
        { planId: "p1", name: "Planning agent (checking the plan)" },
        { planId: "p1", name: "Planning agent (drawing the prototype)" },
        { planId: "p1", name: "Planning agent (writing the spec)" },
        { planId: "p1", name: "Planning agent (checking the spec)" },
        null,
      ]);
    },
  );

  it.extend({ spec: "specs/7-feature-planning/spec.md#FR-27" })(
    "discovers open runs across all five lines on resync without asking for feature-planning alone",
    async () => {
      const runs: RunView[] = [
        runOn("plan-create", "r-create", "p-create"),
        runOn("plan-validate", "r-validate", "p-validate"),
        runOn("plan-prototype", "r-prototype", "p-prototype"),
      ];
      const visits: Record<string, VisitView[]> = {
        "r-create": [planVisit("analyze", null, { runId: "r-create" })],
        "r-validate": [planVisit("validate", null, { runId: "r-validate" })],
        "r-prototype": [planVisit("sketch", null, { runId: "r-prototype" })],
      };
      const recorded = recordedPlanFloor({ runs, visits });
      const watch = controllableWatch();
      const opened: Array<{ planId: string; name: string }> = [];
      const writer: PresenceWriter = {
        openPresence: async ({ planId, user }) => {
          opened.push({ planId, name: user.name });
        },
        closePresence: async () => {},
      };
      const floor = {
        runs: {
          ...recorded.floor.runs,
          get: async (id: string) => {
            const run = runs.find((candidate) => candidate.id === id);

            return run ? { run, visits: visits[id] ?? [] } : null;
          },
          watchFloor: () => watch.watch as unknown as FloorWatch,
        },
        stationRuns: recorded.floor.stationRuns,
      };
      const presence = (
        planAgentPresenceOn as (
          floorArg: typeof floor,
          writerArg: PresenceWriter,
        ) => ReturnType<typeof planAgentPresenceOn>
      )(floor, writer);

      presence.start();
      watch.say({ type: "resync" });
      await until(() =>
        recorded.requests.some((request) =>
          request.path.startsWith("/assembly-runs"),
        ),
      );
      await presence.settled();
      presence.stop();

      expect(opened.sort((a, b) => a.planId.localeCompare(b.planId))).toEqual([
        { planId: "p-create", name: "Planning agent (writing the plan)" },
        {
          planId: "p-prototype",
          name: "Planning agent (drawing the prototype)",
        },
        { planId: "p-validate", name: "Planning agent (checking the plan)" },
      ]);
    },
  );
});
