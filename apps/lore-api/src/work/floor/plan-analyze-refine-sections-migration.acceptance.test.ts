import { describe, expect, it } from "vitest";
import { FloorAgentDefs } from "@re-cinq/lore-shared/project/agents/agent-defs-floor.js";
import { InMemoryAgentDefinitions } from "@re-cinq/lore-shared/project/agents/agent-defs-floor.fixture.js";
import {
  shippedFloorAgents,
  type FloorAgentSettings,
} from "@re-cinq/lore-shared/project/agents/pipeline-agents.js";
import {
  floorApiFor,
  readFloorMigrations,
  runFloorMigrations,
} from "./floor-migrations.js";

const REPO_VARIANTS = {
  "github.com/re-cinq/lore": { timeoutMinutes: 45 },
};

describe("plan-analyze floor migration for multi-section Refine (FR-FLOOR-MIGRATION)", () => {
  it("replaces the floor's saved plan-analyze prompt with the shipped md body while keeping its model, timeout and repo variants", async () => {
    const shipped = shippedFloorAgents().get("plan-analyze")!;
    const definitions = await floorWithStalePlanAnalyze(shipped);
    const defs = new FloorAgentDefs(definitions);
    const outcome = await runOnlyMigration0034(defs);
    const migratedRow = (await definitions.get("plan-analyze"))!;
    const resolved = (await defs.resolve("re-cinq/lore", "plan-analyze"))!;

    expect({
      failed: outcome.failed,
      prompt: resolved.prompt,
      orgPrompt: migratedRow.body.settings.prompt,
      model: resolved.model,
      timeoutMinutes: resolved.timeout_minutes,
      variants: migratedRow.body.variants,
    }).toEqual({
      failed: null,
      prompt: shipped.prompt,
      orgPrompt: shipped.prompt,
      model: shipped.model,
      timeoutMinutes: 45,
      variants: REPO_VARIANTS,
    });
  });
});

async function floorWithStalePlanAnalyze(shipped: FloorAgentSettings) {
  const definitions = new InMemoryAgentDefinitions();

  await definitions.put("plan-analyze", {
    settings: {
      model: shipped.model,
      prompt: "Old single-section Refine prompt.",
      image: shipped.image,
      timeoutMinutes: shipped.timeout_minutes,
      config: shipped.config,
    },
    variants: REPO_VARIANTS,
  });

  return definitions;
}

async function runOnlyMigration0034(defs: FloorAgentDefs) {
  const allMigrations = await readFloorMigrations();
  const otherVersions = allMigrations
    .map((migration) => migration.version)
    .filter(
      (version) =>
        version !== "floor/0034_plan_analyze_refines_listed_sections",
    );

  return runFloorMigrations({
    migrations: () => Promise.resolve(allMigrations),
    applied: () => Promise.resolve(otherVersions),
    floor: floorApiFor(defs),
    markApplied: () => Promise.resolve(),
  });
}
