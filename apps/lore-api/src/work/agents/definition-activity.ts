// The station → agent definition map that turns the floor's per-station costs into each definition's activity.

import { AgentActivity } from "@re-cinq/lore-shared/project/agents/agent-activity.js";
import { floorIfConfigured } from "@re-cinq/lore-shared/floor/floor-client.js";
import { readFloorPipelineFiles } from "../floor/seed-floor-pipelines.js";
import { stationDefinitions } from "./pipeline-agents.js";

/** The last 30 days of the agent definitions the shipped lines run, over the costs `activity` reads; the pipeline files are read beside the costs. */
export function readDefinitionActivity(activity: AgentActivity, now: Date) {
  return activity.lastDays(
    now,
    readFloorPipelineFiles().then(stationDefinitions),
  );
}

/** The organisation's agent activity over the floor's own costs, or null on a deployment given no floor, whose activity is unknown rather than none. */
export function orgActivity(): AgentActivity | null {
  const floor = floorIfConfigured();

  return (
    floor &&
    new AgentActivity((filter) => floor.costs.summary(filter, "station"))
  );
}
