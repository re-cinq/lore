import { describe, expect, it } from "vitest";
import { extendedPrompt } from "@re-cinq/floor-pipeline";
import type { FloorAgents } from "@re-cinq/lore-shared/project/agents/pipeline-agents.js";
import { FloorAgentDefs } from "@re-cinq/lore-shared/project/agents/agent-defs-floor.js";
import { InMemoryAgentDefinitions } from "@re-cinq/lore-shared/project/agents/agent-defs-floor.fixture.js";
import { InMemoryRepoSkills } from "@re-cinq/lore-shared/project/skills/skill-defs-memory.js";
import { InMemoryRepoPackSyncs } from "@re-cinq/lore-shared/project/repo-pack-syncs/repo-pack-syncs-memory.js";
import type { ShippedCatalog } from "./pack-loader.js";
import {
  FakeRepoLinesFloor,
  POST_COMMENT_STATION,
  openRunsProblem,
} from "./repo-lines-floor.fixtures.js";
import { floorSettingsOf } from "./floor-agent-settings.js";
import {
  ACME_REVIEW_TEXT,
  fakeLeases,
  TRIAGE_AGENT_TEXT,
  skillText,
  SHIPPED_REVIEWER,
  TRIAGE_PIPELINE_TEXT,
} from "./pack-fakes.fixtures.js";
import {
  syncRepoPack,
  syncRepoPackUnderLease,
  type RepoPackSyncDeps,
} from "./sync-repo-pack.js";

const SHIPPED: ShippedCatalog = {
  pipelines: [],
  agents: new Map([["reviewer", SHIPPED_REVIEWER]]) as FloorAgents,
  skills: new Map(),
};
const MODEL_ONLY = "---\nmodel: claude-opus-5-5\n---\n";
const HELPER_TEXT =
  "---\nimage: acme/agent:2\ntimeout_minutes: 10\n---\nHelp out.\n";

interface SyncState {
  head: string;
  files: Record<string, string>;
  headFailure: Error | null;
  belowVersion: string;
  below: ShippedCatalog;
  now: Date;
}

const FIRST_SYNC_AT = new Date("2026-12-09T10:00:00Z");
const REVIEWER_FILE = ".lore/agents/reviewer.md";

async function fakeSync(files: Record<string, string>) {
  const definitions = new InMemoryAgentDefinitions();

  await definitions.put("reviewer", {
    settings: floorSettingsOf(SHIPPED_REVIEWER),
  });

  const state: SyncState = {
    head: "9a7b72d",
    files,
    headFailure: null,
    belowVersion: "35c9e97:none",
    below: SHIPPED,
    now: FIRST_SYNC_AT,
  };
  const syncs = new InMemoryRepoPackSyncs();
  const skills = new InMemoryRepoSkills();
  const floor = new FloorAgentDefs(definitions, "github.com");
  const lines = new FakeRepoLinesFloor();

  await lines.stations.put("post-comment", POST_COMMENT_STATION);
  const deps: RepoPackSyncDeps = {
    now: () => state.now,
    loreValues: {},
    reader: {
      headCommit: async () => {
        if (state.headFailure) {
          throw state.headFailure;
        }

        return state.head;
      },
      tree: async () => Object.keys(state.files),
      fileText: async (_repo, path) => state.files[path],
    },
    belowVersion: async () => state.belowVersion,
    below: async () => state.below,
    floor,
    lines,
    skills,
    syncs,
  };

  return { deps, definitions, syncs, skills, lines, state };
}

async function reviewerVersions(definitions: InMemoryAgentDefinitions) {
  return (await definitions.versions("reviewer")).length;
}

async function reviewerBody(definitions: InMemoryAgentDefinitions) {
  return (await definitions.get("reviewer"))?.body;
}

describe("syncRepoPack", () => {
  it("applies image acme/agent:3, the MCP server tools and the env variable LOG_LEVEL of .lore/agents/reviewer.md as acme/widgets' variant, with no reader of the repository's branch rule among its dependencies", async () => {
    const { deps, definitions } = await fakeSync({
      ".lore/agents/reviewer.md": [
        "---",
        "image: acme/agent:3",
        "config:",
        "  env:",
        "    LOG_LEVEL: debug",
        "  mcp_servers:",
        "    - name: tools",
        "      transport: http",
        "      url: https://tools.example/mcp",
        "---",
        "",
      ].join("\n"),
    });

    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      refused: result.status === "applied" ? result.refused : result,
      variant: (await definitions.get("reviewer"))?.body.variants,
      dependencies: Object.keys(deps).toSorted(),
    }).toEqual({
      refused: [],
      variant: {
        "github.com/acme/widgets": {
          image: "acme/agent:3",
          config: {
            env: { LOG_LEVEL: "debug" },
            mcp_servers: [
              {
                name: "tools",
                transport: "http",
                url: "https://tools.example/mcp",
              },
            ],
          },
        },
      },
      dependencies: [
        "below",
        "belowVersion",
        "floor",
        "lines",
        "loreValues",
        "now",
        "reader",
        "skills",
        "syncs",
      ],
    });
  });

  it("writes model claude-opus-5-5 alone as acme/widgets' variant of reviewer when .lore/agents/reviewer.md sets only the model, and records the sync at 9a7b72d", async () => {
    const { deps, definitions, syncs } = await fakeSync({
      ".lore/agents/reviewer.md": MODEL_ONLY,
    });

    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      result,
      body: (await definitions.get("reviewer"))?.body,
      row: await syncs.read("acme/widgets"),
    }).toEqual({
      result: {
        status: "applied",
        commit: "9a7b72d",
        changed: ["variant/reviewer"],
        refused: [],
      },
      body: {
        settings: floorSettingsOf(SHIPPED_REVIEWER),
        variants: { "github.com/acme/widgets": { model: "claude-opus-5-5" } },
      },
      row: {
        repo: "acme/widgets",
        commit: "9a7b72d",
        belowVersion: "35c9e97:none",
        appliedAt: new Date("2026-12-09T10:00:00Z"),
        agents: [{ name: "reviewer", source: "override", path: REVIEWER_FILE }],
        skills: [],
        lines: [],
        refusedFiles: [],
        error: null,
        errorAt: null,
      },
    });
  });

  it("writes the reviewer prompt extended with the text of .lore/agents/reviewer.extra.md as the variant, recording an extension", async () => {
    const { deps, definitions, syncs } = await fakeSync({
      ".lore/agents/reviewer.extra.md": "Check our naming rules.",
    });

    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      result,
      variants: (await reviewerBody(definitions))?.variants,
      agents: (await syncs.read("acme/widgets"))?.agents,
    }).toEqual({
      result: {
        status: "applied",
        commit: "9a7b72d",
        changed: ["variant/reviewer"],
        refused: [],
      },
      variants: {
        "github.com/acme/widgets": {
          prompt: extendedPrompt(
            SHIPPED_REVIEWER.prompt as string,
            "Check our naming rules.",
          ),
        },
      },
      agents: [
        {
          name: "reviewer",
          source: "extension",
          path: ".lore/agents/reviewer.extra.md",
        },
      ],
    });
  });

  it("answers unchanged at 9a7b72d, putting nothing and keeping appliedAt, when the head and the layers below are those of the last sync", async () => {
    const { deps, definitions, syncs, state } = await fakeSync({
      [REVIEWER_FILE]: MODEL_ONLY,
    });

    await syncRepoPack(deps, "acme/widgets");
    const versions = await reviewerVersions(definitions);

    state.now = new Date("2026-12-09T11:00:00Z");
    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      result,
      versions: await reviewerVersions(definitions),
      appliedAt: (await syncs.read("acme/widgets"))?.appliedAt,
    }).toEqual({
      result: { status: "unchanged", commit: "9a7b72d" },
      versions,
      appliedAt: FIRST_SYNC_AT,
    });
  });

  it("applies beef123 with nothing changed and no floor version when .lore/agents/reviewer.md is identical at the new head", async () => {
    const { deps, definitions, syncs, state } = await fakeSync({
      [REVIEWER_FILE]: MODEL_ONLY,
    });

    await syncRepoPack(deps, "acme/widgets");
    const versions = await reviewerVersions(definitions);

    state.head = "beef123";
    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      result,
      versions: await reviewerVersions(definitions),
      commit: (await syncs.read("acme/widgets"))?.commit,
    }).toEqual({
      result: {
        status: "applied",
        commit: "beef123",
        changed: [],
        refused: [],
      },
      versions,
      commit: "beef123",
    });
  });

  it("removes the reviewer variant and lists no agents when .lore/agents/reviewer.md is gone at the new head", async () => {
    const { deps, definitions, syncs, state } = await fakeSync({
      [REVIEWER_FILE]: MODEL_ONLY,
    });

    await syncRepoPack(deps, "acme/widgets");
    state.head = "beef123";
    state.files = {};
    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      result,
      body: await reviewerBody(definitions),
      agents: (await syncs.read("acme/widgets"))?.agents,
    }).toEqual({
      result: {
        status: "applied",
        commit: "beef123",
        changed: ["removed-variant/reviewer"],
        refused: [],
      },
      body: { settings: floorSettingsOf(SHIPPED_REVIEWER) },
      agents: [],
    });
  });

  it("keeps a gemini-4-carbon variant of reviewer written outside the sync when the repository has no .lore files and no sync row", async () => {
    const { deps, definitions } = await fakeSync({});

    await definitions.put("reviewer", {
      settings: floorSettingsOf(SHIPPED_REVIEWER),
      variants: { "github.com/acme/widgets": { model: "gemini-4-carbon" } },
    });

    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      result,
      variants: (await reviewerBody(definitions))?.variants,
    }).toEqual({
      result: {
        status: "applied",
        commit: "9a7b72d",
        changed: [],
        refused: [],
      },
      variants: { "github.com/acme/widgets": { model: "gemini-4-carbon" } },
    });
  });

  it("replaces a gemini-4-carbon variant with timeoutMinutes 90 by model claude-opus-5-5 alone when .lore/agents/reviewer.md sets only the model", async () => {
    const { deps, definitions } = await fakeSync({
      [REVIEWER_FILE]: MODEL_ONLY,
    });

    await definitions.put("reviewer", {
      settings: floorSettingsOf(SHIPPED_REVIEWER),
      variants: {
        "github.com/acme/widgets": {
          model: "gemini-4-carbon",
          timeoutMinutes: 90,
        },
      },
    });

    await syncRepoPack(deps, "acme/widgets");

    expect((await reviewerBody(definitions))?.variants).toEqual({
      "github.com/acme/widgets": { model: "claude-opus-5-5" },
    });
  });

  it("keeps the claude-opus-5-5 variant when .lore/agents/reviewer.md is refused for its unknown key modle at the new head", async () => {
    const { deps, definitions, syncs, state } = await fakeSync({
      [REVIEWER_FILE]: MODEL_ONLY,
    });

    await syncRepoPack(deps, "acme/widgets");
    state.head = "beef123";
    state.files = { [REVIEWER_FILE]: "---\nmodle: claude-opus-5-5\n---\n" };
    const result = await syncRepoPack(deps, "acme/widgets");
    const row = await syncs.read("acme/widgets");

    expect({
      result,
      variants: (await reviewerBody(definitions))?.variants,
      refusedFiles: row?.refusedFiles,
      agents: row?.agents,
    }).toEqual({
      result: {
        status: "applied",
        commit: "beef123",
        changed: [],
        refused: [
          {
            path: REVIEWER_FILE,
            reason: 'reviewer.md: ✖ Unrecognized key: "modle"',
          },
        ],
      },
      variants: { "github.com/acme/widgets": { model: "claude-opus-5-5" } },
      refusedFiles: [
        {
          path: REVIEWER_FILE,
          reason: 'reviewer.md: ✖ Unrecognized key: "modle"',
        },
      ],
      agents: [{ name: "reviewer", source: "override", path: REVIEWER_FILE }],
    });
  });

  it("records helper as a new agent and puts nothing when .lore/agents/helper.md is a full definition nothing below supplies", async () => {
    const { deps, definitions, syncs } = await fakeSync({
      ".lore/agents/helper.md": HELPER_TEXT,
    });

    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      result,
      helper: await definitions.get("helper"),
      agents: (await syncs.read("acme/widgets"))?.agents,
    }).toEqual({
      result: {
        status: "applied",
        commit: "9a7b72d",
        changed: [],
        refused: [],
      },
      helper: null,
      agents: [
        { name: "helper", source: "new", path: ".lore/agents/helper.md" },
      ],
    });
  });

  it("leaves the org default and acme/gadgets' variant as they were when acme/widgets syncs a model-only reviewer file", async () => {
    const { deps, definitions } = await fakeSync({
      [REVIEWER_FILE]: MODEL_ONLY,
    });

    await definitions.put("reviewer", {
      settings: floorSettingsOf(SHIPPED_REVIEWER),
      variants: { "github.com/acme/gadgets": { model: "gemini-4-carbon" } },
    });

    await syncRepoPack(deps, "acme/widgets");

    expect(await reviewerBody(definitions)).toEqual({
      settings: floorSettingsOf(SHIPPED_REVIEWER),
      variants: {
        "github.com/acme/gadgets": { model: "gemini-4-carbon" },
        "github.com/acme/widgets": { model: "claude-opus-5-5" },
      },
    });
  });

  it("answers failed with HTTP 502 and keeps the first sync's row and variant when the repository cannot be reached", async () => {
    const { deps, definitions, syncs, state } = await fakeSync({
      [REVIEWER_FILE]: MODEL_ONLY,
    });

    await syncRepoPack(deps, "acme/widgets");
    const firstRow = await syncs.read("acme/widgets");
    const body = await reviewerBody(definitions);

    state.now = new Date("2026-12-09T11:00:00Z");
    state.headFailure = new Error("HTTP 502");
    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      result,
      row: await syncs.read("acme/widgets"),
      body: await reviewerBody(definitions),
    }).toEqual({
      result: { status: "failed", error: "HTTP 502" },
      row: { ...firstRow, error: "HTTP 502", errorAt: state.now },
      body,
    });
  });

  it("stores an empty row with error HTTP 502 when acme/widgets cannot be reached and never synced", async () => {
    const { deps, syncs, state } = await fakeSync({});

    state.headFailure = new Error("HTTP 502");
    const result = await syncRepoPack(deps, "acme/widgets");

    expect({ result, row: await syncs.read("acme/widgets") }).toEqual({
      result: { status: "failed", error: "HTTP 502" },
      row: {
        repo: "acme/widgets",
        commit: null,
        belowVersion: null,
        appliedAt: null,
        agents: [],
        skills: [],
        lines: [],
        refusedFiles: [],
        error: "HTTP 502",
        errorAt: FIRST_SYNC_AT,
      },
    });
  });

  it("applies again and clears error and errorAt when the repository answers at the commit a failed sync followed", async () => {
    const { deps, syncs, state } = await fakeSync({
      [REVIEWER_FILE]: MODEL_ONLY,
    });

    await syncRepoPack(deps, "acme/widgets");
    state.headFailure = new Error("HTTP 502");
    await syncRepoPack(deps, "acme/widgets");
    state.headFailure = null;
    const result = await syncRepoPack(deps, "acme/widgets");
    const row = await syncs.read("acme/widgets");

    expect({
      status: result.status,
      error: row?.error,
      errorAt: row?.errorAt,
    }).toEqual({
      status: "applied",
      error: null,
      errorAt: null,
    });
  });

  it("applies the new prompt extended when the layers below change to 70aa1e9:none at the same commit", async () => {
    const { deps, definitions, syncs, state } = await fakeSync({
      ".lore/agents/reviewer.extra.md": "Check our naming rules.",
    });

    await syncRepoPack(deps, "acme/widgets");
    state.belowVersion = "70aa1e9:none";
    state.below = {
      ...SHIPPED,
      agents: new Map([
        ["reviewer", { ...SHIPPED_REVIEWER, prompt: "Review it again." }],
      ]) as FloorAgents,
    };
    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      result,
      variants: (await reviewerBody(definitions))?.variants,
      belowVersion: (await syncs.read("acme/widgets"))?.belowVersion,
    }).toEqual({
      result: {
        status: "applied",
        commit: "9a7b72d",
        changed: ["variant/reviewer"],
        refused: [],
      },
      variants: {
        "github.com/acme/widgets": {
          prompt: extendedPrompt("Review it again.", "Check our naming rules."),
        },
      },
      belowVersion: "70aa1e9:none",
    });
  });

  it("fails with no floor definition ghost and records it when .lore/agents/ghost.md overrides an agent the floor never held", async () => {
    const { deps, syncs, state } = await fakeSync({
      ".lore/agents/ghost.md": MODEL_ONLY,
    });

    state.below = {
      ...SHIPPED,
      agents: new Map([
        ["reviewer", SHIPPED_REVIEWER],
        ["ghost", SHIPPED_REVIEWER],
      ]) as FloorAgents,
    };

    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      result,
      error: (await syncs.read("acme/widgets"))?.error,
    }).toEqual({
      result: {
        status: "failed",
        error: "the floor holds no agent definition ghost",
      },
      error: "the floor holds no agent definition ghost",
    });
  });

  it("removes the reviewer variant a failed sync wrote when both agent files are gone at the new head", async () => {
    const { deps, definitions, state } = await fakeSync({
      [REVIEWER_FILE]: MODEL_ONLY,
      ".lore/agents/ghost.md": MODEL_ONLY,
    });

    state.below = {
      ...SHIPPED,
      agents: new Map([
        ["reviewer", SHIPPED_REVIEWER],
        ["ghost", SHIPPED_REVIEWER],
      ]) as FloorAgents,
    };

    await syncRepoPack(deps, "acme/widgets");
    state.head = "beef123";
    state.files = {};
    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      result,
      body: await reviewerBody(definitions),
    }).toEqual({
      result: {
        status: "applied",
        commit: "beef123",
        changed: ["removed-variant/reviewer"],
        refused: [],
      },
      body: { settings: floorSettingsOf(SHIPPED_REVIEWER) },
    });
  });

  it("keeps the claude-opus-5-5 variant and its override row when .lore/lines/triage/agents/reviewer.md is refused for its unknown key modle at the new head", async () => {
    const lineFile = ".lore/lines/triage/agents/reviewer.md";
    const { deps, definitions, syncs, state } = await fakeSync({
      ".lore/lines/triage/assembly-line.yaml": TRIAGE_PIPELINE_TEXT,
      [lineFile]: MODEL_ONLY,
    });

    await syncRepoPack(deps, "acme/widgets");
    state.head = "beef123";
    state.files = {
      ...state.files,
      [lineFile]: "---\nmodle: claude-opus-5-5\n---\n",
    };
    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      changed: result.status === "applied" ? result.changed : result,
      variants: (await reviewerBody(definitions))?.variants,
      agents: (await syncs.read("acme/widgets"))?.agents,
    }).toEqual({
      changed: [],
      variants: { "github.com/acme/widgets": { model: "claude-opus-5-5" } },
      agents: [{ name: "reviewer", source: "override", path: lineFile }],
    });
  });

  it("stores .lore/lines/triage/agents/reviewer.md as the path of the reviewer override a line folder sets", async () => {
    const lineFile = ".lore/lines/triage/agents/reviewer.md";
    const { deps, syncs } = await fakeSync({
      ".lore/lines/triage/assembly-line.yaml": TRIAGE_PIPELINE_TEXT,
      [lineFile]: MODEL_ONLY,
    });

    await syncRepoPack(deps, "acme/widgets");

    expect((await syncs.read("acme/widgets"))?.agents).toEqual([
      { name: "reviewer", source: "override", path: lineFile },
    ]);
  });
});

const ACME_REVIEW_FILE = ".lore/skills/acme-review.md";

describe("syncRepoPack skills", () => {
  it("stores .lore/skills/acme-review.md as acme/widgets' row, lists it and reports skill/acme-review, leaving acme/gadgets without it", async () => {
    const { deps, syncs, skills } = await fakeSync({
      [ACME_REVIEW_FILE]: ACME_REVIEW_TEXT,
    });

    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      result,
      widgets: await skills.repoSkill("acme/widgets", "acme-review"),
      gadgets: await skills.repoSkill("acme/gadgets", "acme-review"),
      listed: (await syncs.read("acme/widgets"))?.skills,
    }).toEqual({
      result: {
        status: "applied",
        commit: "9a7b72d",
        changed: ["skill/acme-review"],
        refused: [],
      },
      widgets: {
        name: "acme-review",
        title: "Acme review",
        description: "Reviews the Acme way.",
        model: null,
        content: ACME_REVIEW_TEXT,
        enabled: true,
        projectId: "acme/widgets",
      },
      gadgets: null,
      listed: ["acme-review"],
    });
  });

  it("writes nothing when beef123 holds the same .lore/skills/acme-review.md as 9a7b72d", async () => {
    const { deps, skills, state } = await fakeSync({
      [ACME_REVIEW_FILE]: ACME_REVIEW_TEXT,
    });

    await syncRepoPack(deps, "acme/widgets");
    const held = await skills.repoSkill("acme/widgets", "acme-review");

    state.head = "beef123";
    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      result,
      row: await skills.repoSkill("acme/widgets", "acme-review"),
    }).toEqual({
      result: {
        status: "applied",
        commit: "beef123",
        changed: [],
        refused: [],
      },
      row: held,
    });
  });

  it("answers unchanged at 9a7b72d for a second sync of a repository whose only file is .lore/skills/acme-review.md", async () => {
    const { deps } = await fakeSync({ [ACME_REVIEW_FILE]: ACME_REVIEW_TEXT });

    await syncRepoPack(deps, "acme/widgets");

    expect(await syncRepoPack(deps, "acme/widgets")).toEqual({
      status: "unchanged",
      commit: "9a7b72d",
    });
  });

  it("puts acme-review again with the new content and reports skill/acme-review when the file changes at beef123", async () => {
    const { deps, skills, state } = await fakeSync({
      [ACME_REVIEW_FILE]: ACME_REVIEW_TEXT,
    });
    const newer = skillText("Acme review", "Reviews it the new way.");

    await syncRepoPack(deps, "acme/widgets");
    state.head = "beef123";
    state.files = { [ACME_REVIEW_FILE]: newer };
    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      changed: result.status === "applied" ? result.changed : [],
      content: (await skills.repoSkill("acme/widgets", "acme-review"))?.content,
    }).toEqual({ changed: ["skill/acme-review"], content: newer });
  });

  it("removes the acme-review row and the listing when .lore/skills/acme-review.md is gone at beef123", async () => {
    const { deps, syncs, skills, state } = await fakeSync({
      [ACME_REVIEW_FILE]: ACME_REVIEW_TEXT,
    });

    await syncRepoPack(deps, "acme/widgets");
    state.head = "beef123";
    state.files = {};
    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      result,
      row: await skills.repoSkill("acme/widgets", "acme-review"),
      listed: (await syncs.read("acme/widgets"))?.skills,
    }).toEqual({
      result: {
        status: "applied",
        commit: "beef123",
        changed: ["removed-skill/acme-review"],
        refused: [],
      },
      row: null,
      listed: [],
    });
  });

  it("keeps the stored acme-review row and its listing when .lore/skills/acme-review.md is refused for its missing lore-help block at beef123", async () => {
    const { deps, syncs, skills, state } = await fakeSync({
      [ACME_REVIEW_FILE]: ACME_REVIEW_TEXT,
    });

    await syncRepoPack(deps, "acme/widgets");
    state.head = "beef123";
    state.files = { [ACME_REVIEW_FILE]: "# Acme review\nNo help block.\n" };
    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      changed: result.status === "applied" ? result.changed : null,
      content: (await skills.repoSkill("acme/widgets", "acme-review"))?.content,
      listed: (await syncs.read("acme/widgets"))?.skills,
    }).toEqual({
      changed: [],
      content: ACME_REVIEW_TEXT,
      listed: ["acme-review"],
    });
  });

  it("never removes a row of another-skill that acme/widgets holds but its last sync does not list", async () => {
    const { deps, skills, state } = await fakeSync({
      [ACME_REVIEW_FILE]: ACME_REVIEW_TEXT,
    });

    await skills.putRepoSkill("acme/widgets", {
      name: "another-skill",
      title: "Another",
      description: "",
      model: null,
      content: "written by another process",
    });
    await syncRepoPack(deps, "acme/widgets");
    state.head = "beef123";
    state.files = {};
    await syncRepoPack(deps, "acme/widgets");

    expect(skills.namesOf("acme/widgets")).toEqual(["another-skill"]);
  });

  it("stores no row for .lore/skills/lore-context.md, a skill built into Lore's agents, and lists none", async () => {
    const { deps, syncs, skills } = await fakeSync({
      ".lore/skills/lore-context.md": skillText("Context", "Our context."),
    });

    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      refused: result.status === "applied" ? result.refused.length : null,
      names: skills.namesOf("acme/widgets"),
      listed: (await syncs.read("acme/widgets"))?.skills,
    }).toEqual({ refused: 1, names: [], listed: [] });
  });
});

describe("syncRepoPackUnderLease", () => {
  const WIDGETS_LEASE = "repo-pack-sync:acme/widgets";

  it("applies acme/widgets under the lease repo-pack-sync:acme/widgets and frees it afterwards", async () => {
    const { deps } = await fakeSync({ [REVIEWER_FILE]: MODEL_ONLY });
    const leases = fakeLeases();

    const result = await syncRepoPackUnderLease(
      deps,
      { leases, holder: "replica-a" },
      "acme/widgets",
    );

    expect({ result, held: [...leases.held] }).toEqual({
      result: {
        status: "applied",
        commit: "9a7b72d",
        changed: ["variant/reviewer"],
        refused: [],
      },
      held: [],
    });
  });

  it("answers lease held and writes no variant and no row when replica-b holds repo-pack-sync:acme/widgets", async () => {
    const { deps, definitions, syncs } = await fakeSync({
      [REVIEWER_FILE]: MODEL_ONLY,
    });
    const leases = fakeLeases();

    await leases.acquire(WIDGETS_LEASE, null, "replica-b", 300);

    const result = await syncRepoPackUnderLease(
      deps,
      { leases, holder: "replica-a" },
      "acme/widgets",
    );

    expect({
      result,
      variants: (await reviewerBody(definitions))?.variants,
      row: await syncs.read("acme/widgets"),
      held: [...leases.held],
    }).toEqual({
      result: { skipped: "lease held" },
      variants: undefined,
      row: null,
      held: [[WIDGETS_LEASE, "replica-b"]],
    });
  });

  it("answers lease held for Acme/Widgets while repo-pack-sync:acme/widgets is held", async () => {
    const { deps } = await fakeSync({ [REVIEWER_FILE]: MODEL_ONLY });
    const leases = fakeLeases();

    await leases.acquire(WIDGETS_LEASE, null, "replica-b", 300);

    const result = await syncRepoPackUnderLease(
      deps,
      { leases, holder: "replica-a" },
      "Acme/Widgets",
    );

    expect(result).toEqual({ skipped: "lease held" });
  });

  it("syncs acme/gadgets while replica-b holds the lease of acme/widgets", async () => {
    const { deps } = await fakeSync({ [REVIEWER_FILE]: MODEL_ONLY });
    const leases = fakeLeases();

    await leases.acquire(WIDGETS_LEASE, null, "replica-b", 300);

    const result = await syncRepoPackUnderLease(
      deps,
      { leases, holder: "replica-a" },
      "acme/gadgets",
    );

    expect({ result, held: [...leases.held] }).toEqual({
      result: {
        status: "applied",
        commit: "9a7b72d",
        changed: ["variant/reviewer"],
        refused: [],
      },
      held: [[WIDGETS_LEASE, "replica-b"]],
    });
  });

  it("frees the lease when the sync fails with HTTP 502", async () => {
    const { deps, state } = await fakeSync({ [REVIEWER_FILE]: MODEL_ONLY });
    const leases = fakeLeases();

    state.headFailure = new Error("HTTP 502");

    const result = await syncRepoPackUnderLease(
      deps,
      { leases, holder: "replica-a" },
      "acme/widgets",
    );

    expect({ result, held: [...leases.held] }).toEqual({
      result: { status: "failed", error: "HTTP 502" },
      held: [],
    });
  });
});

const TRIAGER_FILE = ".lore/agents/triager.md";

function lineFileOf(name: string, agent = "triager"): [string, string] {
  return [
    `.lore/lines/${name}/assembly-line.yaml`,
    TRIAGE_PIPELINE_TEXT.replace("id: triage", `id: ${name}`).replace(
      "agent_definition: triager",
      `agent_definition: ${agent}`,
    ),
  ];
}

function filesOf(...entries: [string, string][]): Record<string, string> {
  return Object.fromEntries(entries);
}

const TRIAGE_EXPERIMENT = lineFileOf("triage-experiment");

describe("syncRepoPack lines", () => {
  it("puts the line triage-experiment and its station work on the floor as acme-widgets-triage-experiment and acme-widgets-triage-experiment-work, with its new agent triager as acme-widgets-triager", async () => {
    const { deps, syncs, lines } = await fakeSync({
      [TRIAGER_FILE]: TRIAGE_AGENT_TEXT,
      ...filesOf(TRIAGE_EXPERIMENT),
    });

    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      result,
      lines: lines.lines.ids(),
      stations: lines.stations.ids(),
      agents: lines.agentDefinitions.ids(),
      station: (await lines.stations.get("acme-widgets-triage-experiment-work"))
        ?.body.agentDefinition,
      listed: (await syncs.read("acme/widgets"))?.lines,
    }).toEqual({
      result: {
        status: "applied",
        commit: "9a7b72d",
        changed: ["line/triage-experiment"],
        refused: [],
      },
      lines: ["acme-widgets-triage-experiment"],
      stations: ["post-comment", "acme-widgets-triage-experiment-work"],
      agents: ["acme-widgets-triager"],
      station: "acme-widgets-triager",
      listed: ["triage-experiment"],
    });
  });

  it("puts acme-widgets-triager on the floor with image ghcr.io/re-cinq/lore-agent:3ef9f8a when its file names ${LORE_AGENT_IMAGE}", async () => {
    const { deps, lines } = await fakeSync({
      [TRIAGER_FILE]: TRIAGE_AGENT_TEXT.replace(
        "acme/agent:2",
        "${LORE_AGENT_IMAGE}",
      ),
      ...filesOf(TRIAGE_EXPERIMENT),
    });

    const result = await syncRepoPack(
      {
        ...deps,
        loreValues: { LORE_AGENT_IMAGE: "ghcr.io/re-cinq/lore-agent:3ef9f8a" },
      },
      "acme/widgets",
    );

    expect({
      refused: result.status === "applied" ? result.refused : result,
      image: (await lines.agentDefinitions.get("acme-widgets-triager"))?.body
        .settings.image,
    }).toEqual({ refused: [], image: "ghcr.io/re-cinq/lore-agent:3ef9f8a" });
  });

  it("holds a line triage-experiment for acme/widgets and another for acme/gadgets under two ids", async () => {
    const { deps, lines } = await fakeSync({
      [TRIAGER_FILE]: TRIAGE_AGENT_TEXT,
      ...filesOf(TRIAGE_EXPERIMENT),
    });

    await syncRepoPack(deps, "acme/widgets");
    await syncRepoPack(deps, "acme/gadgets");

    expect(lines.lines.ids()).toEqual([
      "acme-widgets-triage-experiment",
      "acme-gadgets-triage-experiment",
    ]);
  });

  it("refuses the line broken naming nobody-home and still applies the line triage-experiment beside it", async () => {
    const [brokenPath, brokenText] = lineFileOf("broken", "nobody-home");
    const { deps, lines } = await fakeSync({
      [TRIAGER_FILE]: TRIAGE_AGENT_TEXT,
      ...filesOf(TRIAGE_EXPERIMENT, [brokenPath, brokenText]),
    });

    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      lines: lines.lines.ids(),
      refused:
        result.status === "applied"
          ? result.refused.map((file) => file.path)
          : result,
    }).toEqual({
      lines: ["acme-widgets-triage-experiment"],
      refused: [brokenPath],
    });
  });

  it("refuses the line triage-experiment for naming ghost-station, which neither its file nor the floor holds", async () => {
    const [path, text] = TRIAGE_EXPERIMENT;
    const { deps, lines } = await fakeSync({
      [TRIAGER_FILE]: TRIAGE_AGENT_TEXT,
      [path]: text.replace(
        "      station: work\n",
        "      station: ghost-station\n",
      ),
    });

    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      lines: lines.lines.ids(),
      reasons:
        result.status === "applied"
          ? result.refused.map((file) => file.reason)
          : result,
    }).toEqual({
      lines: [],
      reasons: [
        "the line names the station ghost-station, which the file does not declare and the floor does not hold",
      ],
    });
  });

  it("writes nothing when a sync at a new head finds the line triage-experiment, its station and the agent triager as the floor holds them", async () => {
    const { deps, state, lines } = await fakeSync({
      [TRIAGER_FILE]: TRIAGE_AGENT_TEXT,
      ...filesOf(TRIAGE_EXPERIMENT),
    });

    await syncRepoPack(deps, "acme/widgets");
    state.head = "beef123";
    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      changed: result.status === "applied" ? result.changed : result,
      versions: [
        (await lines.lines.versions("acme-widgets-triage-experiment")).length,
        (await lines.stations.versions("acme-widgets-triage-experiment-work"))
          .length,
        (await lines.agentDefinitions.versions("acme-widgets-triager")).length,
      ],
    }).toEqual({ changed: [], versions: [1, 1, 1] });
  });

  it("archives the line triage-experiment, its station and the agent triager when .lore/lines/ is removed, and every version stays readable", async () => {
    const { deps, state, syncs, lines } = await fakeSync({
      [TRIAGER_FILE]: TRIAGE_AGENT_TEXT,
      ...filesOf(TRIAGE_EXPERIMENT),
    });

    await syncRepoPack(deps, "acme/widgets");
    state.head = "beef123";
    state.files = { [TRIAGER_FILE]: TRIAGE_AGENT_TEXT };
    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      changed: result.status === "applied" ? result.changed : result,
      lines: lines.lines.ids(),
      stations: lines.stations.ids(),
      agents: lines.agentDefinitions.ids(),
      versions: (await lines.lines.versions("acme-widgets-triage-experiment"))
        .length,
      listed: (await syncs.read("acme/widgets"))?.lines,
    }).toEqual({
      changed: ["removed-line/triage-experiment"],
      lines: [],
      stations: ["post-comment"],
      agents: [],
      versions: 1,
      listed: [],
    });
  });

  it("keeps the agent triager on the floor when the line second-experiment still names it after the line triage-experiment is removed", async () => {
    const second = lineFileOf("second-experiment");
    const { deps, state, lines } = await fakeSync({
      [TRIAGER_FILE]: TRIAGE_AGENT_TEXT,
      ...filesOf(TRIAGE_EXPERIMENT, second),
    });

    await syncRepoPack(deps, "acme/widgets");
    state.head = "beef123";
    state.files = { [TRIAGER_FILE]: TRIAGE_AGENT_TEXT, ...filesOf(second) };
    await syncRepoPack(deps, "acme/widgets");

    expect({
      lines: lines.lines.ids(),
      agents: lines.agentDefinitions.ids(),
    }).toEqual({
      lines: ["acme-widgets-second-experiment"],
      agents: ["acme-widgets-triager"],
    });
  });

  it("keeps the line triage-experiment listed and on the floor when the floor refuses its archive for open runs, and archives it at the next sync", async () => {
    const { deps, state, syncs, lines } = await fakeSync({
      [TRIAGER_FILE]: TRIAGE_AGENT_TEXT,
      ...filesOf(TRIAGE_EXPERIMENT),
    });

    await syncRepoPack(deps, "acme/widgets");
    state.head = "beef123";
    state.files = { [TRIAGER_FILE]: TRIAGE_AGENT_TEXT };
    lines.lines.failArchivesWith(
      openRunsProblem("acme-widgets-triage-experiment"),
    );
    const blocked = await syncRepoPack(deps, "acme/widgets");
    const afterBlocked = {
      result: blocked,
      lines: lines.lines.ids(),
      stations: lines.stations.ids(),
      agents: lines.agentDefinitions.ids(),
      listed: (await syncs.read("acme/widgets"))?.lines,
    };

    lines.lines.failArchivesWith(null);
    state.head = "cafe456";
    const retried = await syncRepoPack(deps, "acme/widgets");

    expect({
      afterBlocked,
      retried: retried.status === "applied" ? retried.changed : retried,
      lines: lines.lines.ids(),
      listed: (await syncs.read("acme/widgets"))?.lines,
    }).toEqual({
      afterBlocked: {
        result: {
          status: "applied",
          commit: "beef123",
          changed: [],
          refused: [],
        },
        lines: ["acme-widgets-triage-experiment"],
        stations: ["post-comment", "acme-widgets-triage-experiment-work"],
        agents: ["acme-widgets-triager"],
        listed: ["triage-experiment"],
      },
      retried: ["removed-line/triage-experiment"],
      lines: [],
      listed: [],
    });
  });

  it("archives no line of acme/widgets that its last sync did not list", async () => {
    const { deps, lines } = await fakeSync({});

    await lines.lines.put("acme-widgets-by-hand", {
      entry: "a",
      exit: "a",
      args: {},
      nodes: [],
      edges: [],
    });
    await syncRepoPack(deps, "acme/widgets");

    expect(lines.lines.ids()).toEqual(["acme-widgets-by-hand"]);
  });

  it("keeps the line triage-experiment on the floor and listed when its file is refused at a new head", async () => {
    const { deps, state, syncs, lines } = await fakeSync({
      [TRIAGER_FILE]: TRIAGE_AGENT_TEXT,
      ...filesOf(TRIAGE_EXPERIMENT),
    });

    await syncRepoPack(deps, "acme/widgets");
    state.head = "beef123";
    state.files = {
      [TRIAGER_FILE]: TRIAGE_AGENT_TEXT,
      ...filesOf(lineFileOf("triage-experiment", "nobody-home")),
    };
    await syncRepoPack(deps, "acme/widgets");

    expect({
      lines: lines.lines.ids(),
      agents: lines.agentDefinitions.ids(),
      listed: (await syncs.read("acme/widgets"))?.lines,
    }).toEqual({
      lines: ["acme-widgets-triage-experiment"],
      agents: ["acme-widgets-triager"],
      listed: ["triage-experiment"],
    });
  });
});

const CODE_REVIEW = lineFileOf("code-review");
const SHARED_CODE_REVIEW = {
  entry: "review",
  exit: "done",
  args: {},
  nodes: [{ id: "review", station: "post-comment" }, { id: "done" }],
  edges: [{ from: "review", to: "done", on: "success" }],
};

async function replacingSync(files: Record<string, string>) {
  const sync = await fakeSync(files);

  await sync.lines.lines.put("code-review", SHARED_CODE_REVIEW);
  sync.state.below = { ...SHIPPED, pipelines: ["code-review"] };

  return sync;
}

describe("syncRepoPack lines named like a line below", () => {
  it("puts code-review as acme/widgets' own version, its station work as acme-widgets-code-review-work and its new agent triager as acme-widgets-triager, and leaves the floor-wide line unchanged", async () => {
    const { deps, syncs, lines } = await replacingSync({
      [TRIAGER_FILE]: TRIAGE_AGENT_TEXT,
      ...filesOf(CODE_REVIEW),
    });

    const result = await syncRepoPack(deps, "acme/widgets");
    const own = await lines.lines
      .forRepo("github.com/acme/widgets")
      .get("code-review");

    expect({
      result,
      floorWide: (await lines.lines.versions("code-review")).map(
        (version) => version.body,
      ),
      own: { id: own?.id, nodes: own?.body.nodes },
      gadgets: await lines.lines
        .forRepo("github.com/acme/gadgets")
        .get("code-review"),
      lines: lines.lines.ids(),
      stations: lines.stations.ids(),
      station: (await lines.stations.get("acme-widgets-code-review-work"))?.body
        .agentDefinition,
      agents: lines.agentDefinitions.ids(),
      listed: (await syncs.read("acme/widgets"))?.lines,
    }).toEqual({
      result: {
        status: "applied",
        commit: "9a7b72d",
        changed: ["line/code-review"],
        refused: [],
      },
      floorWide: [SHARED_CODE_REVIEW],
      own: {
        id: "code-review@github.com/acme/widgets",
        nodes: [
          {
            id: "work",
            station: "acme-widgets-code-review-work",
            bind: { target: "repo" },
          },
          { id: "done" },
        ],
      },
      gadgets: null,
      lines: ["code-review"],
      stations: ["post-comment", "acme-widgets-code-review-work"],
      station: "acme-widgets-triager",
      agents: ["acme-widgets-triager"],
      listed: ["code-review"],
    });
  });

  it("writes nothing when a sync at a new head finds acme/widgets' version of code-review as the floor holds it", async () => {
    const { deps, state, lines } = await replacingSync({
      [TRIAGER_FILE]: TRIAGE_AGENT_TEXT,
      ...filesOf(CODE_REVIEW),
    });

    await syncRepoPack(deps, "acme/widgets");
    state.head = "beef123";
    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      changed: result.status === "applied" ? result.changed : result,
      versions: (
        await lines.lines
          .forRepo("github.com/acme/widgets")
          .versions("code-review")
      ).length,
    }).toEqual({ changed: [], versions: 1 });
  });

  it("archives acme/widgets' version of code-review, its station work and the agent triager when the folder goes, and keeps the floor-wide line code-review", async () => {
    const { deps, state, syncs, lines } = await replacingSync({
      [TRIAGER_FILE]: TRIAGE_AGENT_TEXT,
      ...filesOf(CODE_REVIEW),
    });

    await syncRepoPack(deps, "acme/widgets");
    state.head = "beef123";
    state.files = { [TRIAGER_FILE]: TRIAGE_AGENT_TEXT };
    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      changed: result.status === "applied" ? result.changed : result,
      own: await lines.lines
        .forRepo("github.com/acme/widgets")
        .get("code-review"),
      lines: lines.lines.ids(),
      stations: lines.stations.ids(),
      agents: lines.agentDefinitions.ids(),
      listed: (await syncs.read("acme/widgets"))?.lines,
    }).toEqual({
      changed: ["removed-line/code-review"],
      own: null,
      lines: ["code-review"],
      stations: ["post-comment"],
      agents: [],
      listed: [],
    });
  });

  it("keeps acme/widgets' version of code-review listed and on the floor when the floor refuses its archive for open runs, and archives it at the next sync", async () => {
    const { deps, state, syncs, lines } = await replacingSync({
      [TRIAGER_FILE]: TRIAGE_AGENT_TEXT,
      ...filesOf(CODE_REVIEW),
    });

    await syncRepoPack(deps, "acme/widgets");
    state.head = "beef123";
    state.files = { [TRIAGER_FILE]: TRIAGE_AGENT_TEXT };
    lines.repoLines.failArchivesWith(
      openRunsProblem("code-review@github.com/acme/widgets"),
    );
    const blocked = await syncRepoPack(deps, "acme/widgets");
    const afterBlocked = {
      changed: blocked.status === "applied" ? blocked.changed : blocked,
      own: lines.repoLines.ids(),
      stations: lines.stations.ids(),
      listed: (await syncs.read("acme/widgets"))?.lines,
    };

    lines.repoLines.failArchivesWith(null);
    state.head = "cafe456";
    const retried = await syncRepoPack(deps, "acme/widgets");

    expect({
      afterBlocked,
      retried: retried.status === "applied" ? retried.changed : retried,
      own: lines.repoLines.ids(),
      lines: lines.lines.ids(),
      listed: (await syncs.read("acme/widgets"))?.lines,
    }).toEqual({
      afterBlocked: {
        changed: [],
        own: ["code-review@github.com/acme/widgets"],
        stations: ["post-comment", "acme-widgets-code-review-work"],
        listed: ["code-review"],
      },
      retried: ["removed-line/code-review"],
      own: [],
      lines: ["code-review"],
      listed: [],
    });
  });

  it("stores brief.md of acme/widgets' version of code-review as a blob and names its hash in the version's files", async () => {
    const [path, text] = CODE_REVIEW;
    const { deps, lines } = await replacingSync({
      [TRIAGER_FILE]: TRIAGE_AGENT_TEXT,
      [path]: text.replace(
        "  id: code-review\n",
        "  id: code-review\n  files:\n    brief.md: Review the diff.\n",
      ),
    });

    const result = await syncRepoPack(deps, "acme/widgets");
    const files =
      (await lines.lines.forRepo("github.com/acme/widgets").get("code-review"))
        ?.body.files ?? {};

    expect({
      refused: result.status === "applied" ? result.refused : result,
      names: Object.keys(files),
      stored: lines.blobText(files["brief.md"]),
    }).toEqual({
      refused: [],
      names: ["brief.md"],
      stored: "Review the diff.",
    });
  });

  it("refuses .lore/lines/code-review/assembly-line.yaml when the floor holds no floor-wide code-review, and still applies the line triage-experiment", async () => {
    const [path, text] = CODE_REVIEW;
    const { deps, state, syncs, lines } = await fakeSync({
      [TRIAGER_FILE]: TRIAGE_AGENT_TEXT,
      [path]: text,
      ...filesOf(TRIAGE_EXPERIMENT),
    });

    state.below = { ...SHIPPED, pipelines: ["code-review"] };
    const result = await syncRepoPack(deps, "acme/widgets");

    expect({
      result,
      lines: lines.lines.ids(),
      own: lines.repoLines.ids(),
      listed: (await syncs.read("acme/widgets"))?.lines,
    }).toEqual({
      result: {
        status: "applied",
        commit: "9a7b72d",
        changed: ["line/triage-experiment"],
        refused: [
          {
            path,
            reason:
              "the floor holds no floor-wide version of code-review to replace",
          },
        ],
      },
      lines: ["acme-widgets-triage-experiment"],
      own: [],
      listed: ["triage-experiment"],
    });
  });
});
