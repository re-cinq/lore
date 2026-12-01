import { describe, expect, it } from "vitest";
import { loadAgentDefaults } from "./agent-defaults-files.js";
import { shippedFloorAgents } from "./pipeline-agents.js";

describe("implementation-loop agent skill declarations (FR6)", () => {
  it("declares the tdd-loop skill on loop-dod, loop-tdd-round, and loop-fix-ci, and legacy-characterize on loop-dod", () => {
    const defaults = new Map(loadAgentDefaults().map((def) => [def.name, def]));
    const expected = {
      "loop-dod": { tddLoop: true, legacyCharacterize: true },
      "loop-tdd-round": { tddLoop: true },
      "loop-fix-ci": { tddLoop: true },
    };

    expect(loopSkillSummary(defaults)).toEqual(expected);
    expect(loopSkillSummary(shippedFloorAgents())).toEqual(expected);
  });
});

type ConfiguredAgents = ReadonlyMap<
  string,
  { config?: Record<string, unknown> | null }
>;

function loopSkillSummary(agents: ConfiguredAgents) {
  return {
    "loop-dod": {
      tddLoop: agentHasSkill(agents, "loop-dod", "tdd-loop"),
      legacyCharacterize: agentHasSkill(
        agents,
        "loop-dod",
        "legacy-characterize",
      ),
    },
    "loop-tdd-round": {
      tddLoop: agentHasSkill(agents, "loop-tdd-round", "tdd-loop"),
    },
    "loop-fix-ci": {
      tddLoop: agentHasSkill(agents, "loop-fix-ci", "tdd-loop"),
    },
  };
}

function agentHasSkill(
  agents: ConfiguredAgents,
  name: string,
  skill: string,
): boolean {
  const skills = agents.get(name)?.config?.skills;

  return Array.isArray(skills) && skills.includes(skill);
}
