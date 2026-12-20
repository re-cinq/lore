import { afterEach, describe, expect, it, vi } from "vitest";
import { readFloorPipelineFiles } from "./seed-floor-pipelines.js";
import { shippedFloorAgents } from "@re-cinq/lore-shared/project/agents/pipeline-agents.js";
import { InMemoryAgentDefinitions } from "@re-cinq/lore-shared/project/agents/agent-defs-floor.fixture.js";
import { FloorAgentDefs } from "@re-cinq/lore-shared/project/agents/agent-defs-floor.js";
import {
  floorApiFor,
  productionFloorMigrationDeps,
  readFloorMigrations,
  runFloorMigrations,
  type FloorMigrationDeps,
  type FloorMigrationPool,
  type NamedFloorMigration,
} from "./floor-migrations.js";

function migration(version: string, agent: string): NamedFloorMigration {
  return {
    version,
    migrate: ({ updatePrompt }) => updatePrompt(agent, `${agent}.md`),
  };
}

function deps(
  migrations: NamedFloorMigration[],
  applied: string[] = [],
  refused: string[] = [],
) {
  const written: string[] = [];
  const marked: string[] = [];
  const migrationDeps: FloorMigrationDeps = {
    migrations: () => Promise.resolve(migrations),
    applied: () => Promise.resolve(applied),
    floor: {
      updatePrompt: (agent, file) => {
        if (refused.includes(agent)) {
          return Promise.reject(new Error(`floor refused ${agent}`));
        }

        written.push(`${agent} <- ${file}`);

        return Promise.resolve();
      },
      updateTimeout: () => Promise.resolve(),
      updateSkills: () => Promise.resolve(),
      updateEnv: () => Promise.resolve(),
      updateModel: () => Promise.resolve(),
      updateModelFallback: () => Promise.resolve(),
    },
    markApplied: (version) => {
      marked.push(version);

      return Promise.resolve();
    },
  };

  return { migrationDeps, written, marked };
}

describe("runFloorMigrations", () => {
  it("runs floor/0001 not yet applied and records it", async () => {
    const { migrationDeps, written, marked } = deps([
      migration("floor/0001_a", "loop-dod"),
    ]);

    const outcome = await runFloorMigrations(migrationDeps);

    expect({ written, marked, outcome }).toEqual({
      written: ["loop-dod <- loop-dod.md"],
      marked: ["floor/0001_a"],
      outcome: { applied: ["floor/0001_a"], failed: null },
    });
  });

  it("skips floor/0001 when the ledger already holds it and runs floor/0002", async () => {
    const { migrationDeps, written, marked } = deps(
      [
        migration("floor/0002_b", "loop-sync"),
        migration("floor/0001_a", "loop-dod"),
      ],
      ["floor/0001_a"],
    );

    await runFloorMigrations(migrationDeps);

    expect({ written, marked }).toEqual({
      written: ["loop-sync <- loop-sync.md"],
      marked: ["floor/0002_b"],
    });
  });

  it("stops at floor/0001 when the floor refuses it, leaving floor/0002 for the next boot", async () => {
    const { migrationDeps, written, marked } = deps(
      [
        migration("floor/0001_a", "loop-dod"),
        migration("floor/0002_b", "loop-sync"),
      ],
      [],
      ["loop-dod"],
    );

    const outcome = await runFloorMigrations(migrationDeps);

    expect({ written, marked, outcome }).toEqual({
      written: [],
      marked: [],
      outcome: {
        applied: [],
        failed: { name: "floor/0001_a", reason: "floor refused loop-dod" },
      },
    });
  });
});

describe("readFloorMigrations", () => {
  it("names floor/0001 to floor/0015, whose every prompt, timeout, skills list, env and model comes from a shipped agent file", async () => {
    const shipped = shippedFloorAgents();
    const written = await everyWrite();

    expect({
      versions: written.versions,
      unshipped: written.writes.filter(
        ({ field, file }) => !shippedValue(shipped, field, file),
      ),
    }).toEqual({
      versions: [
        "floor/0001_loop_agents_assemble_context",
        "floor/0002_loop_agents_read_brief",
        "floor/0003_spec_links_carry_content_hash",
        "floor/0004_spec_tickets_tested_missing_reason",
        "floor/0005_spec_write_timeout",
        "floor/0006_spec_tickets_settled_statements",
        "floor/0007_station_skills",
        "floor/0008_plan_agents_read_user_story",
        "floor/0009_plan_sketches_downstream",
        "floor/0010_refine_acts_on_thread_outcome",
        "floor/0011_spec_tickets_decompose_leaves_closed_tickets",
        "floor/0012_spec_tickets_decompose_scoped_tasks",
        "floor/0013_ticket_agents_search_first",
        "floor/0014_commit_author_from_settings",
        "floor/0015_models_from_loop_bench",
        "floor/0016_round_closes_test_gaps_first",
        "floor/0020_checks_claim_only_what_they_read",
        "floor/0021_issue_check_reads_the_implementation_check",
        "floor/0022_every_agent_on_gemini",
        "floor/0023_code_writers_back_on_claude",
        "floor/0024_decompose_names_only_real_files",
        "floor/0024_review_back_on_claude",
        "floor/0025_acceptance_tests_go_back_to_dod",
        "floor/0025_story_without_test_changes",
        "floor/0026_review_reads_generated_files_as_diff",
        "floor/0027_text_agents_on_gemini_4_hydrogen",
        "floor/0028_decompose_decides_from_code",
        "floor/0029_answered_questions_are_settled",
        "floor/0030_review_reports_cost_access_and_failure",
        "floor/0031_agents_find_the_default_branch",
        "floor/0032_review_agents_fall_back_to_sonnet",
        "floor/0033_loop_fix_ci_ci_only",
        "floor/0034_plan_analyze_refines_listed_sections",
        "floor/0035_dod_names_what_is_unclear",
      ],
      unshipped: [],
    });
  });
});

describe("every floor migration", () => {
  it("writes only agents a shipped pipeline names, since the floor holds no other and one refused write stops every later migration", async () => {
    const named = new Set(
      (await readFloorPipelineFiles()).flatMap(({ text }) =>
        [...text.matchAll(/agent_definition: ([\w-]+)/g)].map(
          ([, agent]) => agent,
        ),
      ),
    );
    const { writes } = await everyWrite();

    expect(
      writes.filter(({ agent }) => !named.has(agent)).map(({ agent }) => agent),
    ).toEqual([]);
  });
});

describe("floor/0005_spec_write_timeout", () => {
  it("writes spec-write's shipped 30-minute timeout to the floor, and no prompt", async () => {
    const shipped = shippedFloorAgents().get("spec-write");
    const { writes } = await everyWrite("floor/0005_spec_write_timeout");

    expect({ shipped: shipped?.timeout_minutes, writes }).toEqual({
      shipped: 30,
      writes: [
        {
          field: "timeout_minutes",
          agent: "spec-write",
          file: "spec-write.md",
        },
      ],
    });
  });

  it("raises spec-write's timeout on the floor to 30 minutes and keeps its model, prompt, image, config and every repo's variant", async () => {
    const floor = new InMemoryAgentDefinitions();
    const saved = {
      settings: {
        model: "claude-opus-4-7",
        prompt: "Write the section.",
        image: "ghcr.io/re-cinq/agent:1",
        timeoutMinutes: 15,
        config: { skills: ["lore-context"] },
      },
      variants: { "github.com/re-cinq/lore": { model: "gemini-3.1-pro" } },
    };

    await floor.put("spec-write", saved);
    const [timeout] = (await readFloorMigrations()).filter(
      (named) => named.version === "floor/0005_spec_write_timeout",
    );

    await timeout!.migrate(floorApiFor(new FloorAgentDefs(floor)));

    expect((await floor.get("spec-write"))?.body).toEqual({
      ...saved,
      settings: { ...saved.settings, timeoutMinutes: 30 },
    });
  });
});

describe("floor/0007_station_skills", () => {
  it("writes the skills of the seven stations the migration names, and nothing else", async () => {
    const { writes } = await everyWrite("floor/0007_station_skills");

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual(
      [
        "loop-tdd-round",
        "loop-dod",
        "loop-fix-ci",
        "code-review",
        "code-review-recheck",
        "triage-reproduce",
        "plan-analyze",
      ].map((agent) => `skills ${agent}`),
    );
  });
});

describe("floor/0008_plan_agents_read_user_story", () => {
  it("writes the shipped prompts of plan-analyze and plan-validate, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0008_plan_agents_read_user_story",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt plan-analyze",
      "prompt plan-validate",
    ]);
  });
});

describe("floor/0009_plan_sketches_downstream", () => {
  it("writes the shipped prompts of plan-analyze, spec-draft, spec-rework and spec-tickets-decompose, and nothing else", async () => {
    const { writes } = await everyWrite("floor/0009_plan_sketches_downstream");

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt plan-analyze",
      "prompt spec-draft",
      "prompt spec-rework",
      "prompt spec-tickets-decompose",
    ]);
  });
});

describe("floor/0010_refine_acts_on_thread_outcome", () => {
  it("writes the shipped prompts of plan-sketch and plan-analyze, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0010_refine_acts_on_thread_outcome",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt plan-sketch",
      "prompt plan-analyze",
    ]);
  });
});

describe("floor/0011_spec_tickets_decompose_leaves_closed_tickets", () => {
  it("writes the shipped prompt of spec-tickets-decompose, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0011_spec_tickets_decompose_leaves_closed_tickets",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt spec-tickets-decompose",
    ]);
  });
});

describe("floor/0012_spec_tickets_decompose_scoped_tasks", () => {
  it("writes the shipped prompt of spec-tickets-decompose again, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0012_spec_tickets_decompose_scoped_tasks",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt spec-tickets-decompose",
    ]);
  });
});

describe("floor/0013_ticket_agents_search_first", () => {
  it("writes the shipped prompts of spec-tickets-decompose and triage-decompose, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0013_ticket_agents_search_first",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt spec-tickets-decompose",
      "prompt triage-decompose",
    ]);
  });
});

describe("floor/0014_commit_author_from_settings", () => {
  it("writes the shipped prompt and env of the five agents that commit and a pipeline names, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0014_commit_author_from_settings",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual(
      [
        "loop-dod",
        "loop-fix-ci",
        "loop-tdd-round",
        "spec-draft",
        "spec-rework",
      ].flatMap((agent) => [`prompt ${agent}`, `env ${agent}`]),
    );
  });
});

describe("floor/0015_models_from_loop_bench", () => {
  it("writes the shipped model of the thirteen agents loop-bench picked, and nothing else", async () => {
    const { writes } = await everyWrite("floor/0015_models_from_loop_bench");

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual(
      [
        "loop-tdd-round",
        "spec-upkeep-update-specs",
        "onboard-author",
        "loop-fix-ci",
        "loop-sync",
        "onboard-fix-ci",
        "spec-upkeep-fix-ci",
        "loop-dod",
        "spec-qa-generate",
        "spec-qa-answer",
        "spec-qa-recheck",
        "spec-draft",
        "spec-tickets-decompose",
      ].map((agent) => `model ${agent}`),
    );
  });
});

describe("floor/0016_round_closes_test_gaps_first", () => {
  it("writes the shipped prompt of loop-tdd-round, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0016_round_closes_test_gaps_first",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt loop-tdd-round",
    ]);
  });
});

describe("floor/0020_checks_claim_only_what_they_read", () => {
  it("writes the shipped prompts of review-implementation and review-issue, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0020_checks_claim_only_what_they_read",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt review-implementation",
      "prompt review-issue",
    ]);
  });
});

describe("floor/0021_issue_check_reads_the_implementation_check", () => {
  it("writes the shipped prompt of review-issue, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0021_issue_check_reads_the_implementation_check",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt review-issue",
    ]);
  });
});

describe("floor/0022_every_agent_on_gemini", () => {
  it("writes the model of every agent a pipeline names that ran on Claude, fifteen of them, and nothing else", async () => {
    const { writes } = await everyWrite("floor/0022_every_agent_on_gemini");

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual(
      [
        "loop-tdd-round",
        "loop-test-review",
        "spec-upkeep-update-specs",
        "onboard-author",
        "review-story",
        "review-implementation",
        "review-issue",
        "review-docs",
        "code-review-refine",
        "plan-analyze",
        "plan-sketch",
        "plan-validate",
        "spec-analysis",
        "spec-write",
        "spec-rework",
      ].map((agent) => `model ${agent}`),
    );
  });
});

describe("floor/0023_code_writers_back_on_claude", () => {
  it("writes the model of the three agents that write code, of loop-test-review and of the six planning and spec-writing agents, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0023_code_writers_back_on_claude",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "model loop-tdd-round",
      "model loop-test-review",
      "model spec-upkeep-update-specs",
      "model onboard-author",
      "model plan-analyze",
      "model plan-sketch",
      "model plan-validate",
      "model spec-analysis",
      "model spec-write",
      "model spec-rework",
    ]);
  });
});

describe("floor/0024_review_back_on_claude", () => {
  it("writes the model of the four story review agents and of code-review-refine, and nothing else", async () => {
    const { writes } = await everyWrite("floor/0024_review_back_on_claude");

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "model review-story",
      "model review-implementation",
      "model review-issue",
      "model review-docs",
      "model code-review-refine",
    ]);
  });
});

describe("floor/0025_story_without_test_changes", () => {
  it("writes the shipped prompt of review-story, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0025_story_without_test_changes",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt review-story",
    ]);
  });
});

describe("floor/0027_text_agents_on_gemini_4_hydrogen", () => {
  it("writes the model of changelog-intro, release-notes and digest-refine, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0027_text_agents_on_gemini_4_hydrogen",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "model changelog-intro",
      "model release-notes",
      "model digest-refine",
    ]);
  });
});

describe("floor/0026_review_reads_generated_files_as_diff", () => {
  it("writes the shipped prompts of review-story, review-implementation and review-issue, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0026_review_reads_generated_files_as_diff",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt review-story",
      "prompt review-implementation",
      "prompt review-issue",
    ]);
  });
});

describe("floor/0028_decompose_decides_from_code", () => {
  it("writes the shipped prompt of spec-tickets-decompose that lists not_ticketed statements, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0028_decompose_decides_from_code",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt spec-tickets-decompose",
    ]);
  });
});

describe("floor/0030_review_reports_cost_access_and_failure", () => {
  it("writes the shipped prompts of review-implementation, code-review and code-review-recheck, which report work that repeats, a caller who reaches what is not theirs and what a failing call leaves behind, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0030_review_reports_cost_access_and_failure",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt review-implementation",
      "prompt code-review",
      "prompt code-review-recheck",
    ]);
  });
});

describe("floor/0031_agents_find_the_default_branch", () => {
  it("writes the shipped prompts of the ten agents on a shipped line that fetch, merge, rebase onto or diff against the default branch, whose commands now name it as <DEFAULT>, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0031_agents_find_the_default_branch",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt onboard-fix-ci",
      "prompt loop-dod",
      "prompt loop-tdd-round",
      "prompt loop-test-review",
      "prompt loop-fix-ci",
      "prompt loop-sync",
      "prompt spec-draft",
      "prompt spec-rework",
      "prompt code-review",
      "prompt code-review-recheck",
    ]);
  });
});

describe("floor/0029_answered_questions_are_settled", () => {
  it("writes the shipped prompts of spec-analysis, spec-draft, spec-write and spec-rework, which say an answered question is settled, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0029_answered_questions_are_settled",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt spec-analysis",
      "prompt spec-draft",
      "prompt spec-write",
      "prompt spec-rework",
    ]);
  });
});

describe("floor/0033_loop_fix_ci_ci_only", () => {
  it("0033 re-seeds loop-fix-ci's prompt so the floor's copy stops fixing review findings", async () => {
    const { writes } = await everyWrite("floor/0033_loop_fix_ci_ci_only");

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt loop-fix-ci",
    ]);
  });
});

describe("floor/0035_dod_names_what_is_unclear", () => {
  it("writes the shipped prompt of loop-dod, which names what is unclear, and nothing else", async () => {
    const { writes } = await everyWrite("floor/0035_dod_names_what_is_unclear");

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt loop-dod",
    ]);
  });
});

describe("updateSkills", () => {
  afterEach(() => vi.unstubAllEnvs());

  const saved = {
    settings: {
      model: "claude-opus-4-7",
      prompt: "Review the pull request.",
      image: "ghcr.io/re-cinq/agent:1",
      timeoutMinutes: 15,
      config: {
        skills: ["lore-context", "tdd-loop"],
        skills_source: "https://old.example/skills",
        mcp_servers: [{ name: "lore" }],
        pod_resources: { memory: "2Gi" },
      },
    },
    variants: {
      "github.com/re-cinq/lore": {
        config: { skills: ["cli-design"] },
      },
    },
  };

  async function updated(body: Parameters<InMemoryAgentDefinitions["put"]>[1]) {
    const floor = new InMemoryAgentDefinitions();

    await floor.put("code-review", body);
    await floorApiFor(new FloorAgentDefs(floor)).updateSkills(
      "code-review",
      "code-review.md",
    );

    return (await floor.get("code-review"))?.body;
  }

  it("replaces the org default's skills with the shipped list and keeps everything else", async () => {
    vi.stubEnv("LORE_SKILLS_URL", "https://new.example/skills");

    expect(await updated(saved)).toEqual({
      ...saved,
      settings: {
        ...saved.settings,
        config: {
          ...saved.settings.config,
          skills: ["lore-context", "testing"],
        },
      },
    });
  });

  it("gives an org default with no skills_source the one LORE_SKILLS_URL names", async () => {
    vi.stubEnv("LORE_SKILLS_URL", "https://new.example/skills");
    const { skills_source: _kept, ...configWithoutSource } =
      saved.settings.config;

    const body = await updated({
      ...saved,
      settings: { ...saved.settings, config: configWithoutSource },
    });

    expect((body as typeof saved).settings.config.skills_source).toBe(
      "https://new.example/skills",
    );
  });

  it("throws for a file no shipped agent has", async () => {
    const api = floorApiFor(new FloorAgentDefs(new InMemoryAgentDefinitions()));

    await expect(api.updateSkills("ghost", "ghost.md")).rejects.toThrow(
      new Error("no shipped agent file ghost.md has a skills list"),
    );
  });

  it("throws for a shipped file with no skills list", async () => {
    const api = floorApiFor(new FloorAgentDefs(new InMemoryAgentDefinitions()));

    await expect(api.updateSkills("loop-sync", "loop-sync.md")).rejects.toThrow(
      new Error("no shipped agent file loop-sync.md has a skills list"),
    );
  });
});

describe("updateModel", () => {
  const saved = {
    settings: {
      model: "gemini-4-argon",
      prompt: "Fix the build.",
      image: "ghcr.io/re-cinq/agent:1",
      timeoutMinutes: 45,
      prices: {
        "gemini-4-argon": { inputPerMillion: 2, outputPerMillion: 10 },
      },
      config: { skills: ["lore-context"] },
    },
    variants: { "github.com/re-cinq/lore": { timeoutMinutes: 60 } },
  };

  async function updated(agent: string, body: typeof saved) {
    const floor = new InMemoryAgentDefinitions();

    await floor.put(agent, body);
    await floorApiFor(new FloorAgentDefs(floor)).updateModel(
      agent,
      `${agent}.md`,
    );

    return (await floor.get(agent))?.body;
  }

  it("writes loop-fix-ci's shipped gemini-4-carbon and its prices, and keeps the prompt, image, config and every repo's variant", async () => {
    expect(await updated("loop-fix-ci", saved)).toEqual({
      ...saved,
      settings: {
        ...saved.settings,
        model: "gemini-4-carbon",
        prices: {
          "gemini-4-carbon": {
            inputPerMillion: 4,
            outputPerMillion: 20,
            cacheReadPerMillion: 0.4,
          },
        },
      },
    });
  });

  it("writes changelog-intro's shipped gemini-4-hydrogen and drops the prices it ships none of", async () => {
    const { prices: _dropped, ...settings } = {
      ...saved.settings,
      model: "gemini-4-hydrogen",
    };

    expect(await updated("changelog-intro", saved)).toEqual({
      ...saved,
      settings,
    });
  });

  it("throws no shipped agent file ghost.md has a model for an agent no file ships", async () => {
    const api = floorApiFor(new FloorAgentDefs(new InMemoryAgentDefinitions()));

    await expect(api.updateModel("ghost", "ghost.md")).rejects.toThrow(
      new Error("no shipped agent file ghost.md has a model"),
    );
  });
});

describe("updateModelFallback", () => {
  it("writes review-story's shipped fallback claude-sonnet-5-5 and keeps the model, prices and every repo's variant", async () => {
    const saved = {
      settings: {
        model: "gemini-4-argon",
        prompt: "Read the tests.",
        image: "ghcr.io/re-cinq/agent:1",
        timeoutMinutes: 15,
        prices: {
          "gemini-4-argon": { inputPerMillion: 2, outputPerMillion: 10 },
        },
      },
      variants: { "github.com/re-cinq/lore": { timeoutMinutes: 30 } },
    };
    const floor = new InMemoryAgentDefinitions();

    await floor.put("review-story", saved);
    await floorApiFor(new FloorAgentDefs(floor)).updateModelFallback(
      "review-story",
      "review-story.md",
    );

    expect((await floor.get("review-story"))?.body).toEqual({
      ...saved,
      settings: { ...saved.settings, modelFallback: "claude-sonnet-5-5" },
    });
  });

  it("throws no shipped agent file loop-sync.md has a model_fallback for a file that names none", async () => {
    const api = floorApiFor(new FloorAgentDefs(new InMemoryAgentDefinitions()));

    await expect(
      api.updateModelFallback("loop-sync", "loop-sync.md"),
    ).rejects.toThrow(
      new Error("no shipped agent file loop-sync.md has a model_fallback"),
    );
  });
});

describe("floor/0032_review_agents_fall_back_to_sonnet", () => {
  it("writes the shipped fallback claude-sonnet-5-5 of the six review agents, and nothing else", async () => {
    const shipped = shippedFloorAgents();
    const { writes } = await everyWrite(
      "floor/0032_review_agents_fall_back_to_sonnet",
    );

    expect(
      writes.map(
        ({ field, agent, file }) =>
          `${field} ${agent} ${String(shippedValue(shipped, field, file))}`,
      ),
    ).toEqual([
      "model_fallback review-story claude-sonnet-5-5",
      "model_fallback review-implementation claude-sonnet-5-5",
      "model_fallback review-issue claude-sonnet-5-5",
      "model_fallback review-docs claude-sonnet-5-5",
      "model_fallback code-review claude-sonnet-5-5",
      "model_fallback code-review-recheck claude-sonnet-5-5",
    ]);
  });
});

describe("updateEnv", () => {
  const author = {
    LORE_COMMIT_AUTHOR_NAME: "Acme Bot",
    LORE_COMMIT_AUTHOR_EMAIL: "bot@acme.example",
  };
  const saved = {
    settings: {
      model: "claude-opus-4-7",
      prompt: "Round the tests.",
      image: "ghcr.io/re-cinq/agent:1",
      timeoutMinutes: 15,
      config: {
        skills: ["lore-context"],
        env: { LORE_BRANCH_TESTS: "/workspace/target", GIT_AUTHOR_NAME: "Old" },
      },
    },
  };

  it("adds the shipped env with the environment filled in to the org default's env and keeps the env it already has", async () => {
    const floor = new InMemoryAgentDefinitions();

    await floor.put("loop-tdd-round", saved);
    await floorApiFor(new FloorAgentDefs(floor), author).updateEnv(
      "loop-tdd-round",
      "loop-tdd-round.md",
    );

    expect((await floor.get("loop-tdd-round"))?.body).toEqual({
      ...saved,
      settings: {
        ...saved.settings,
        config: {
          ...saved.settings.config,
          env: {
            LORE_BRANCH_TESTS: "/workspace/target",
            GIT_AUTHOR_NAME: "Acme Bot",
            GIT_AUTHOR_EMAIL: "bot@acme.example",
            GIT_COMMITTER_NAME: "Acme Bot",
            GIT_COMMITTER_EMAIL: "bot@acme.example",
          },
        },
      },
    });
  });

  it("throws naming the variable when the environment lacks one the shipped env names", async () => {
    const api = floorApiFor(
      new FloorAgentDefs(new InMemoryAgentDefinitions()),
      {},
    );

    await expect(
      api.updateEnv("loop-tdd-round", "loop-tdd-round.md"),
    ).rejects.toThrow(
      new Error("LORE_COMMIT_AUTHOR_NAME is not set, and a pipeline names it"),
    );
  });

  it("throws for a shipped file with no env", async () => {
    const api = floorApiFor(new FloorAgentDefs(new InMemoryAgentDefinitions()));

    await expect(api.updateEnv("loop-sync", "loop-sync.md")).rejects.toThrow(
      new Error("no shipped agent file loop-sync.md has an env"),
    );
  });
});

interface Write {
  field:
    | "prompt"
    | "timeout_minutes"
    | "skills"
    | "env"
    | "model"
    | "model_fallback";
  agent: string;
  file: string;
}

function shippedValue(
  shipped: ReturnType<typeof shippedFloorAgents>,
  field: Write["field"],
  file: string,
): unknown {
  const agent = shipped.get(file.replace(/\.md$/, ""));

  return field === "skills" || field === "env"
    ? agent?.config?.[field]
    : agent?.[field];
}

async function everyWrite(only?: string) {
  const writes: Write[] = [];
  const migrations = (await readFloorMigrations()).filter(
    (named) => only === undefined || named.version === only,
  );
  const record = (field: Write["field"]) => (agent: string, file: string) => {
    writes.push({ field, agent, file });

    return Promise.resolve();
  };

  for (const { migrate } of migrations) {
    await migrate({
      updatePrompt: record("prompt"),
      updateTimeout: record("timeout_minutes"),
      updateSkills: record("skills"),
      updateEnv: record("env"),
      updateModel: record("model"),
      updateModelFallback: record("model_fallback"),
    });
  }

  return { versions: migrations.map((named) => named.version), writes };
}

describe("floor/0025_acceptance_tests_go_back_to_dod", () => {
  it("writes the shipped prompts of loop-tdd-round and loop-dod, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0025_acceptance_tests_go_back_to_dod",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt loop-tdd-round",
      "prompt loop-dod",
    ]);
  });
});

describe("floor/0024_decompose_names_only_real_files", () => {
  it("writes the shipped prompt of spec-tickets-decompose that names only real files, and nothing else", async () => {
    const { writes } = await everyWrite(
      "floor/0024_decompose_names_only_real_files",
    );

    expect(writes.map(({ field, agent }) => `${field} ${agent}`)).toEqual([
      "prompt spec-tickets-decompose",
    ]);
  });
});

describe("productionFloorMigrationDeps", () => {
  it("reads applied floor/* versions from lore.schema_migrations and inserts each newly applied migration once as floor/<file>", async () => {
    const { pool, queries, versions } = schemaMigrationsPool(["floor/0001_a"]);
    const floor = new InMemoryAgentDefinitions();

    await floor.put("loop-fix-ci", {
      settings: { model: "gemini-4-carbon", prompt: "old" },
    });
    const productionDeps = productionFloorMigrationDeps(pool, {
      FLOOR_API_URL: "https://floor.example",
      FLOOR_SERVICE_TOKEN: "test-token",
    });
    const wiredDeps: FloorMigrationDeps = {
      ...productionDeps,
      migrations: () =>
        Promise.resolve([
          migration("floor/0001_a", "loop-dod"),
          migration("floor/0002_b", "loop-fix-ci"),
        ]),
      floor: floorApiFor(new FloorAgentDefs(floor)),
    };
    const first = await runFloorMigrations(wiredDeps);
    const second = await runFloorMigrations(wiredDeps);

    expect({ first, second, versions, queries }).toEqual({
      first: { applied: ["floor/0002_b"], failed: null },
      second: { applied: [], failed: null },
      versions: ["floor/0001_a", "floor/0002_b"],
      queries: [
        {
          text: "SELECT version FROM lore.schema_migrations WHERE version LIKE 'floor/%'",
          values: undefined,
        },
        {
          text: "INSERT INTO lore.schema_migrations (version) VALUES ($1)",
          values: ["floor/0002_b"],
        },
        {
          text: "SELECT version FROM lore.schema_migrations WHERE version LIKE 'floor/%'",
          values: undefined,
        },
      ],
    });
  });
});

function schemaMigrationsPool(initial: string[]) {
  const versions = [...initial];
  const queries: Array<{ text: string; values: unknown[] | undefined }> = [];
  const pool: FloorMigrationPool = {
    query: async (text, values) => {
      queries.push({ text, values });

      if (text.startsWith("INSERT")) {
        versions.push(String(values?.[0] ?? ""));

        return { rows: [] };
      }

      return { rows: versions.map((version) => ({ version })) };
    },
  };

  return { pool, queries, versions };
}
