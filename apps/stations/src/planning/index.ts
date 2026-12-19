// The stations the external floor dispatches for the planning lines. Each claims its own work from the floor's queue, so starting them is all the wiring there is.
import type { RunningStation } from "@re-cinq/floor-station";
import { startPlanPassEndStation } from "./plan-pass-end/station.js";
import { startPlanHandbackStation } from "./plan-handback/station.js";
import { startPlanFindingsStation } from "./plan-findings/station.js";
import { startPlanGroundingStation } from "./plan-grounding/station.js";
import { startPlanSketchDueStation } from "./plan-sketch-due/station.js";
import { startOpenSpecPrStation } from "./open-spec-pr/station.js";
import { startAssembleStation } from "./assemble/station.js";
import { startSpecFindingsStation } from "./spec-findings/station.js";
import { startSplitSectionsStation } from "./split-sections/station.js";
import { startQaQuestionsStation } from "./qa-questions/station.js";
import { startQaGateStation } from "./qa-gate/station.js";

export function startPlanningStations(): RunningStation[] {
  return [
    startPlanPassEndStation(),
    startPlanHandbackStation(),
    startPlanFindingsStation(),
    startPlanGroundingStation(),
    startPlanSketchDueStation(),
    startSpecFindingsStation(),
    startSplitSectionsStation(),
    startAssembleStation(),
    startQaQuestionsStation(),
    startQaGateStation(),
    startOpenSpecPrStation(),
  ];
}
