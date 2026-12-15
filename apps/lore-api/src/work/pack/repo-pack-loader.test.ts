import { describe, expect, it } from "vitest";
import type { FloorAgents } from "@re-cinq/lore-shared/project/agents/pipeline-agents.js";
import { parseSkillFile } from "@re-cinq/lore-shared/agent-defaults/skill-file.js";
import { packOverlay, type ShippedCatalog } from "./pack-loader.js";
import { isRepoPackFile, repoPackOverlay } from "./repo-pack-loader.js";
import {
  ACME_REVIEW_TEXT,
  SHIPPED_TDD_START,
  TRIAGE_PIPELINE_TEXT,
  skillText,
} from "./pack-fakes.fixtures.js";

const REVIEWER_BELOW = {
  image: "agent:1",
  timeout_minutes: 30,
  prompt: "Review the diff.",
  config: { skills: ["tdd-start"], env: { LOG_LEVEL: "info" } },
};

const MERGER_BELOW = {
  image: "${LORE_AGENT_IMAGE}",
  timeout_minutes: 15,
  prompt: "Merge it.",
};

const BELOW: ShippedCatalog = {
  pipelines: ["code-review"],
  agents: new Map([
    ["reviewer", REVIEWER_BELOW],
    ["merger", MERGER_BELOW],
  ]) as FloorAgents,
  skills: new Map([["tdd-start", SHIPPED_TDD_START]]),
};

const HELPER_TEXT =
  "---\nimage: acme/agent:2\ntimeout_minutes: 10\n---\nHelp out.\n";
const HELPER = {
  image: "acme/agent:2",
  timeout_minutes: 10,
  prompt: "Help out.\n",
};

function lineText(line: string, agent: string): string {
  return TRIAGE_PIPELINE_TEXT.replace("id: triage", `id: ${line}`).replace(
    "agent_definition: triager",
    `agent_definition: ${agent}`,
  );
}

const LORE_VALUES = {
  LORE_AGENT_IMAGE: "ghcr.io/re-cinq/lore-agent:3ef9f8a",
  LORE_MCP_URL: "http://lore-mcp-gateway.lore-api.svc.cluster.local:8080/mcp",
  LORE_SKILLS_URL:
    "http://lore-mcp-gateway.lore-api.svc.cluster.local:8080/skills",
  LORE_COMMIT_AUTHOR_NAME: "Lore",
  LORE_COMMIT_AUTHOR_EMAIL: "lore@example.com",
  LORE_DB_PASSWORD: "never-read",
};

function overlayOf(
  files: Record<string, string>,
  loreValues: Record<string, string> = LORE_VALUES,
) {
  return repoPackOverlay({
    files: Object.entries(files).map(([path, text]) => ({ path, text })),
    below: BELOW,
    loreValues,
  });
}

const GATEWAY_AGENT_TEXT = [
  "---",
  "image: ${LORE_AGENT_IMAGE}",
  "timeout_minutes: 10",
  "config:",
  "  skills_source: ${LORE_SKILLS_URL}",
  "  mcp_servers:",
  "    - name: lore",
  "      transport: http",
  "      url: ${LORE_MCP_URL}",
  "  env:",
  "    GIT_AUTHOR_NAME: ${LORE_COMMIT_AUTHOR_NAME}",
  "    GIT_AUTHOR_EMAIL: ${LORE_COMMIT_AUTHOR_EMAIL}",
  "---",
  "Read the skill.",
  "",
].join("\n");

describe("repoPackOverlay", () => {
  it("loads .lore/agents/reviewer.md, .lore/skills/acme-review.md and the line triage-experiment as exactly one agent, one skill and one line", () => {
    const overlay = overlayOf({
      ".lore/agents/reviewer.md": "---\nmodel: claude-opus-5-5\n---\n",
      ".lore/skills/acme-review.md": ACME_REVIEW_TEXT,
      ".lore/lines/triage-experiment/assembly-line.yaml": lineText(
        "triage-experiment",
        "reviewer",
      ),
    });

    expect({
      agents: [...overlay.agents.keys()],
      skills: [...overlay.skills],
      lineIds: overlay.lineIds,
      lines: overlay.pipelines.length,
      refused: overlay.refused,
    }).toEqual({
      agents: ["reviewer"],
      skills: [
        [
          "acme-review",
          {
            source: "pack-new",
            skill: parseSkillFile("acme-review", ACME_REVIEW_TEXT),
          },
        ],
      ],
      lineIds: ["triage-experiment"],
      lines: 1,
      refused: [],
    });
  });

  it("keeps model alone as what .lore/agents/reviewer.md sets, and inherits its image, timeout, config and prompt", () => {
    const overlay = overlayOf({
      ".lore/agents/reviewer.md": "---\nmodel: claude-opus-5-5\n---\n",
    });

    expect(overlay.agents.get("reviewer")).toEqual({
      source: "override",
      path: ".lore/agents/reviewer.md",
      sets: { model: "claude-opus-5-5" },
      settings: { ...REVIEWER_BELOW, model: "claude-opus-5-5" },
    });
  });

  it("replaces the inherited prompt with the body of .lore/agents/reviewer.md and sets nothing else", () => {
    const overlay = overlayOf({
      ".lore/agents/reviewer.md": "---\n{}\n---\nReview it our way.\n",
    });

    expect(overlay.agents.get("reviewer")).toEqual({
      source: "override",
      path: ".lore/agents/reviewer.md",
      sets: { prompt: "Review it our way.\n" },
      settings: { ...REVIEWER_BELOW, prompt: "Review it our way.\n" },
    });
  });

  it("puts the env the file sets over the inherited config key by key, keeping the inherited skills", () => {
    const overlay = overlayOf({
      ".lore/agents/reviewer.md":
        "---\nconfig:\n  env:\n    LOG_LEVEL: debug\n---\n",
    });

    expect(overlay.agents.get("reviewer")).toEqual({
      source: "override",
      path: ".lore/agents/reviewer.md",
      sets: { config: { env: { LOG_LEVEL: "debug" } } },
      settings: {
        ...REVIEWER_BELOW,
        config: { skills: ["tdd-start"], env: { LOG_LEVEL: "debug" } },
      },
    });
  });

  it("gives merger, which inherits no config, the env .lore/agents/merger.md sets as its whole config", () => {
    const overlay = overlayOf({
      ".lore/agents/merger.md":
        "---\nconfig:\n  env:\n    LOG_LEVEL: debug\n---\n",
    });

    expect(overlay.agents.get("merger")?.settings).toEqual({
      ...MERGER_BELOW,
      config: { env: { LOG_LEVEL: "debug" } },
    });
  });

  it("adds no config to merger when .lore/agents/merger.md sets its timeout alone", () => {
    const overlay = overlayOf({
      ".lore/agents/merger.md": "---\ntimeout_minutes: 45\n---\n",
    });

    expect(Object.keys(overlay.agents.get("merger")?.settings ?? {})).toEqual([
      "image",
      "timeout_minutes",
      "prompt",
    ]);
    expect(overlay.agents.get("merger")?.settings.timeout_minutes).toBe(45);
  });

  it("replaces the whole inherited env when .lore/agents/reviewer.md sets another env name, keeping the inherited skills", () => {
    const overlay = overlayOf({
      ".lore/agents/reviewer.md":
        "---\nconfig:\n  env:\n    TRACE: verbose\n---\n",
    });

    expect(overlay.agents.get("reviewer")?.settings.config).toEqual({
      skills: ["tdd-start"],
      env: { TRACE: "verbose" },
    });
  });

  it.each([
    ["image: ${LORE_DB_PASSWORD}", "LORE_DB_PASSWORD"],
    ["config:\n  env:\n    TOKEN: ${LORE_INGEST_TOKEN}", "LORE_INGEST_TOKEN"],
  ])(
    "refuses .lore/agents/reviewer.md whose frontmatter holds %s",
    (frontmatter, name) => {
      const overlay = overlayOf({
        ".lore/agents/reviewer.md": `---\n${frontmatter}\n---\n`,
      });

      expect({ agents: overlay.agents.size, refused: overlay.refused }).toEqual(
        {
          agents: 0,
          refused: [
            {
              path: ".lore/agents/reviewer.md",
              reason: `\${${name}} is not a value Lore fills into a repository's agent file, which may name only \${LORE_AGENT_IMAGE}, \${LORE_MCP_URL}, \${LORE_SKILLS_URL}, \${LORE_COMMIT_AUTHOR_NAME} and \${LORE_COMMIT_AUTHOR_EMAIL}: write the value itself`,
            },
          ],
        },
      );
    },
  );

  it("fills ${LORE_AGENT_IMAGE}, ${LORE_SKILLS_URL}, ${LORE_MCP_URL} and the commit author into the new agent .lore/agents/skill-reader.md from Lore's values", () => {
    const overlay = overlayOf({
      ".lore/agents/skill-reader.md": GATEWAY_AGENT_TEXT,
    });

    expect({
      settings: overlay.agents.get("skill-reader")?.settings,
      refused: overlay.refused,
    }).toEqual({
      settings: {
        image: "ghcr.io/re-cinq/lore-agent:3ef9f8a",
        timeout_minutes: 10,
        prompt: "Read the skill.\n",
        config: {
          skills_source:
            "http://lore-mcp-gateway.lore-api.svc.cluster.local:8080/skills",
          mcp_servers: [
            {
              name: "lore",
              transport: "http",
              url: "http://lore-mcp-gateway.lore-api.svc.cluster.local:8080/mcp",
            },
          ],
          env: {
            GIT_AUTHOR_NAME: "Lore",
            GIT_AUTHOR_EMAIL: "lore@example.com",
          },
        },
      },
      refused: [],
    });
  });

  it("refuses .lore/agents/skill-reader.md naming ${LORE_MCP_URL} when this install sets no LORE_MCP_URL", () => {
    const { LORE_MCP_URL: _unset, ...withoutGateway } = LORE_VALUES;
    const overlay = overlayOf(
      { ".lore/agents/skill-reader.md": GATEWAY_AGENT_TEXT },
      withoutGateway,
    );

    expect({ agents: overlay.agents.size, refused: overlay.refused }).toEqual({
      agents: 0,
      refused: [
        {
          path: ".lore/agents/skill-reader.md",
          reason:
            "${LORE_MCP_URL} is not set on this Lore install, so Lore has no value to fill in",
        },
      ],
    });
  });

  it("keeps ${LORE_DB_PASSWORD} in the body of .lore/agents/reviewer.md as the text of the prompt", () => {
    const overlay = overlayOf({
      ".lore/agents/reviewer.md":
        "---\n{}\n---\nNever print ${LORE_DB_PASSWORD}.\n",
    });

    expect({
      sets: overlay.agents.get("reviewer")?.sets,
      refused: overlay.refused,
    }).toEqual({
      sets: { prompt: "Never print ${LORE_DB_PASSWORD}.\n" },
      refused: [],
    });
  });

  it("refuses the line triage-experiment when its file names ${LORE_DB_PASSWORD}", () => {
    const overlay = overlayOf({
      ".lore/lines/triage-experiment/assembly-line.yaml": lineText(
        "triage-experiment",
        "reviewer",
      ).replace("Works the ticket.", "Works with ${LORE_DB_PASSWORD}."),
    });

    expect({ lineIds: overlay.lineIds, refused: overlay.refused }).toEqual({
      lineIds: [],
      refused: [
        {
          path: ".lore/lines/triage-experiment/assembly-line.yaml",
          reason:
            "${LORE_DB_PASSWORD} is filled in from Lore's own environment, which a repository file cannot read: write the value itself",
        },
      ],
    });
  });

  it("leaves ${LORE_AGENT_IMAGE}, a placeholder of the layers below, as it is in merger's settings", () => {
    const overlay = overlayOf({
      ".lore/agents/merger.md": "---\ntimeout_minutes: 45\n---\n",
    });

    expect(overlay.agents.get("merger")?.settings.image).toBe(
      "${LORE_AGENT_IMAGE}",
    );
  });

  it("appends .lore/agents/reviewer.extra.md to the inherited prompt and sets nothing", () => {
    const overlay = overlayOf({
      ".lore/agents/reviewer.extra.md": "Check our naming rules.",
    });

    expect(overlay.agents.get("reviewer")).toEqual({
      source: "extension",
      path: ".lore/agents/reviewer.extra.md",
      sets: {},
      settings: {
        ...REVIEWER_BELOW,
        prompt: "Review the diff.\n\nCheck our naming rules.",
      },
    });
  });

  it("reads .lore/agents/acme-helper.md, which nothing below supplies, as a new agent holding all the file sets", () => {
    const overlay = overlayOf({ ".lore/agents/acme-helper.md": HELPER_TEXT });

    expect({
      agent: overlay.agents.get("acme-helper"),
      refused: overlay.refused,
    }).toEqual({
      agent: {
        source: "new",
        path: ".lore/agents/acme-helper.md",
        sets: HELPER,
        settings: HELPER,
      },
      refused: [],
    });
  });

  it.each([
    ["image", "---\ntimeout_minutes: 10\n---\nHelp out.\n"],
    ["timeout_minutes", "---\nimage: acme/agent:2\n---\nHelp out.\n"],
    ["prompt", "---\nimage: acme/agent:2\ntimeout_minutes: 10\n---\n"],
  ])(
    "refuses the new agent .lore/agents/acme-helper.md when it has no %s",
    (field, text) => {
      const overlay = overlayOf({ ".lore/agents/acme-helper.md": text });

      expect({ agents: overlay.agents.size, refused: overlay.refused }).toEqual(
        {
          agents: 0,
          refused: [
            {
              path: ".lore/agents/acme-helper.md",
              reason: `acme-helper has no ${field}, and an agent nothing below this repository supplies needs a prompt, an image and timeout_minutes`,
            },
          ],
        },
      );
    },
  );

  it("refuses .lore/agents/reviewer.md for its unknown key modle, and still loads the skill and the line", () => {
    const overlay = overlayOf({
      ".lore/agents/reviewer.md": "---\nmodle: claude-opus-5-5\n---\n",
      ".lore/skills/acme-review.md": ACME_REVIEW_TEXT,
      ".lore/lines/triage-experiment/assembly-line.yaml": lineText(
        "triage-experiment",
        "reviewer",
      ),
    });

    expect({
      agents: overlay.agents.size,
      skills: [...overlay.skills.keys()],
      lineIds: overlay.lineIds,
      refused: overlay.refused.map((file) => file.path),
      reason: overlay.refused[0]?.reason,
    }).toEqual({
      agents: 0,
      skills: ["acme-review"],
      lineIds: ["triage-experiment"],
      refused: [".lore/agents/reviewer.md"],
      reason: expect.stringContaining("modle"),
    });
  });

  it("refuses .lore/agents/reviewer.md whose MCP server lore sets both visit_token and headers_secret", () => {
    const overlay = overlayOf({
      ".lore/agents/reviewer.md": `---
config:
  mcp_servers:
    - name: lore
      transport: http
      url: https://lore.example/mcp
      headers_secret: lore-auth
      visit_token:
        audience: lore
        scopes: [context:read]
---
`,
    });

    expect({ agents: overlay.agents.size, refused: overlay.refused }).toEqual({
      agents: 0,
      refused: [
        {
          path: ".lore/agents/reviewer.md",
          reason:
            "config.mcp_servers.0: visit_token and headers_secret each set the server's authorization: give one",
        },
      ],
    });
  });

  it("refuses .lore/agents/reviewer.md that holds a prompt and no frontmatter block, as the organisation pack does", () => {
    const overlay = overlayOf({
      ".lore/agents/reviewer.md": "Review it our way.\n",
    });

    expect({ agents: overlay.agents.size, refused: overlay.refused }).toEqual({
      agents: 0,
      refused: [
        {
          path: ".lore/agents/reviewer.md",
          reason: "reviewer.md: missing the --- frontmatter block",
        },
      ],
    });
  });

  it("takes review_required: true in .lore/agents/reviewer.md as Lore's own key, which is no floor setting", () => {
    const overlay = overlayOf({
      ".lore/agents/reviewer.md":
        "---\nreview_required: true\nmodel: claude-opus-5-5\n---\n",
    });

    expect({
      sets: overlay.agents.get("reviewer")?.sets,
      refused: overlay.refused,
    }).toEqual({ sets: { model: "claude-opus-5-5" }, refused: [] });
  });

  it("refuses .lore/agents/reviewer.md whose review_required is the text yes-please", () => {
    const overlay = overlayOf({
      ".lore/agents/reviewer.md": "---\nreview_required: yes-please\n---\n",
    });

    expect({
      agents: overlay.agents.size,
      refused: overlay.refused.map((file) => file.path),
    }).toEqual({ agents: 0, refused: [".lore/agents/reviewer.md"] });
  });

  it("refuses .lore/agents/ghost.extra.md, an extension of an agent nothing below supplies", () => {
    const overlay = overlayOf({ ".lore/agents/ghost.extra.md": "Boo." });

    expect({ agents: overlay.agents.size, refused: overlay.refused }).toEqual({
      agents: 0,
      refused: [
        {
          path: ".lore/agents/ghost.extra.md",
          reason:
            "an extension needs an agent to extend, and nothing below this repository supplies ghost",
        },
      ],
    });
  });

  it("refuses .lore/agents/reviewer.extra.md when .lore/agents/reviewer.md already sets reviewer, and keeps the file's model", () => {
    const overlay = overlayOf({
      ".lore/agents/reviewer.extra.md": "Check our naming rules.",
      ".lore/agents/reviewer.md": "---\nmodel: claude-opus-5-5\n---\n",
    });

    expect({
      sets: overlay.agents.get("reviewer")?.sets,
      refused: overlay.refused,
    }).toEqual({
      sets: { model: "claude-opus-5-5" },
      refused: [
        {
          path: ".lore/agents/reviewer.extra.md",
          reason: "reviewer is already set by .lore/agents/reviewer.md",
        },
      ],
    });
  });

  it("neither loads nor refuses .lore/test-commands.yml, .lore/dod.md and .lore/ingest.yml", () => {
    const overlay = overlayOf({
      ".lore/test-commands.yml": "list: npm test\n",
      ".lore/dod.md": "# Done\n",
      ".lore/ingest.yml": "paths: []\n",
    });

    expect({
      agents: overlay.agents.size,
      skills: overlay.skills.size,
      lines: overlay.pipelines.length,
      refused: overlay.refused,
    }).toEqual({ agents: 0, skills: 0, lines: 0, refused: [] });
  });

  it("refuses a pack-folder file at a path Lore does not read, naming the path in the repository", () => {
    const overlay = overlayOf({
      ".lore/agents/deep/reviewer.md": "---\nmodel: claude-opus-5-5\n---\n",
      ".lore/agents/reviewer.yaml": "model: claude-opus-5-5\n",
      ".lore/lines/notes.md": "# notes\n",
      ".lore/lines/triage-experiment/notes.md": "# notes\n",
      ".lore/lines/experiments/triage-experiment/assembly-line.yaml": lineText(
        "triage-experiment",
        "reviewer",
      ),
      ".lore/lines/skills/assembly-line.yaml": lineText("skills", "reviewer"),
      ".lore/lines/docs/assembly-line.yaml": lineText("docs", "reviewer"),
      ".lore/skills/acme/SKILL.md": skillText("Acme", "Acme."),
    });

    expect({
      agents: overlay.agents.size,
      skills: overlay.skills.size,
      lines: overlay.pipelines.length,
      refused: overlay.refused,
    }).toEqual({
      agents: 0,
      skills: 0,
      lines: 0,
      refused: [
        {
          path: ".lore/agents/deep/reviewer.md",
          reason:
            "Lore does not read this path: .lore/agents/ holds <name>.md and <name>.extra.md",
        },
        {
          path: ".lore/agents/reviewer.yaml",
          reason:
            "Lore does not read this path: .lore/agents/ holds <name>.md and <name>.extra.md",
        },
        {
          path: ".lore/lines/docs/assembly-line.yaml",
          reason:
            "Lore does not read this path: .lore/lines/ holds <line>/assembly-line.yaml and <line>/agents/<name>.md, and no line is named skills, agent-skills or docs",
        },
        {
          path: ".lore/lines/experiments/triage-experiment/assembly-line.yaml",
          reason:
            "Lore does not read this path: .lore/lines/ holds <line>/assembly-line.yaml and <line>/agents/<name>.md, and no line is named skills, agent-skills or docs",
        },
        {
          path: ".lore/lines/notes.md",
          reason:
            "Lore does not read this path: .lore/lines/ holds <line>/assembly-line.yaml and <line>/agents/<name>.md, and no line is named skills, agent-skills or docs",
        },
        {
          path: ".lore/lines/skills/assembly-line.yaml",
          reason:
            "Lore does not read this path: .lore/lines/ holds <line>/assembly-line.yaml and <line>/agents/<name>.md, and no line is named skills, agent-skills or docs",
        },
        {
          path: ".lore/lines/triage-experiment/notes.md",
          reason:
            "Lore does not read this path: .lore/lines/ holds <line>/assembly-line.yaml and <line>/agents/<name>.md, and no line is named skills, agent-skills or docs",
        },
        {
          path: ".lore/skills/acme/SKILL.md",
          reason: "Lore does not read this path: skills/ holds <name>.md",
        },
      ],
    });
  });

  it("refuses .lore/skills/Bad_Name.md for its name, under its path in the repository", () => {
    const overlay = overlayOf({
      ".lore/skills/Bad_Name.md": skillText("Bad", "Bad."),
    });

    expect(overlay.refused).toEqual([
      {
        path: ".lore/skills/Bad_Name.md",
        reason:
          "Bad_Name is not a skill name: use lower-case letters, digits and hyphens",
      },
    ]);
  });

  it("refuses .lore/skills/lore-context.md, a skill built into Lore's agents, naming it, and still loads acme-review", () => {
    const overlay = overlayOf({
      ".lore/skills/lore-context.md": skillText("Context", "Our context."),
      ".lore/skills/acme-review.md": ACME_REVIEW_TEXT,
    });

    expect({
      skills: [...overlay.skills.keys()],
      refused: overlay.refused,
    }).toEqual({
      skills: ["acme-review"],
      refused: [
        {
          path: ".lore/skills/lore-context.md",
          reason:
            "lore-context is built into Lore's agents and a repository cannot replace it: choose another name",
        },
      ],
    });
  });

  it("marks .lore/skills/tdd-start.md as a replacement of the tdd-start the layers below hold", () => {
    const overlay = overlayOf({
      ".lore/skills/tdd-start.md": skillText("TDD start", "Starts it our way."),
    });

    expect(overlay.skills.get("tdd-start")?.source).toBe("replaced");
  });

  it("lets the line triage-experiment name acme-helper, an agent of .lore/agents/", () => {
    const overlay = overlayOf({
      ".lore/agents/acme-helper.md": HELPER_TEXT,
      ".lore/lines/triage-experiment/assembly-line.yaml": lineText(
        "triage-experiment",
        "acme-helper",
      ),
    });

    expect({ lineIds: overlay.lineIds, refused: overlay.refused }).toEqual({
      lineIds: ["triage-experiment"],
      refused: [],
    });
  });

  it("refuses the line triage-experiment when it names nobody-home, an agent nothing supplies", () => {
    const overlay = overlayOf({
      ".lore/lines/triage-experiment/assembly-line.yaml": lineText(
        "triage-experiment",
        "nobody-home",
      ),
    });

    expect({
      lineIds: overlay.lineIds,
      refused: overlay.refused.map((file) => file.path),
      reason: overlay.refused[0]?.reason,
    }).toEqual({
      lineIds: [],
      refused: [".lore/lines/triage-experiment/assembly-line.yaml"],
      reason: expect.stringContaining("nobody-home"),
    });
  });

  it("reads .lore/lines/triage-experiment/agents/triager.md as the line's own new agent triager", () => {
    const overlay = overlayOf({
      ".lore/lines/triage-experiment/assembly-line.yaml": lineText(
        "triage-experiment",
        "triager",
      ),
      ".lore/lines/triage-experiment/agents/triager.md": HELPER_TEXT,
    });

    expect({
      agent: overlay.agents.get("triager"),
      lineIds: overlay.lineIds,
      refused: overlay.refused,
    }).toEqual({
      agent: {
        source: "new",
        path: ".lore/lines/triage-experiment/agents/triager.md",
        sets: HELPER,
        settings: HELPER,
      },
      lineIds: ["triage-experiment"],
      refused: [],
    });
  });

  it("reads a line folder's reviewer.md that sets model alone as an override that inherits the rest, and a reviewer.extra.md as an extension", () => {
    const overridden = overlayOf({
      ".lore/lines/triage-experiment/agents/reviewer.md":
        "---\nmodel: claude-opus-5-5\n---\n",
    });
    const extended = overlayOf({
      ".lore/lines/triage-experiment/agents/reviewer.extra.md":
        "Check our naming rules.",
    });

    expect({
      refused: [...overridden.refused, ...extended.refused],
      overridden: overridden.agents.get("reviewer"),
      extended: extended.agents.get("reviewer"),
    }).toEqual({
      refused: [],
      overridden: {
        source: "override",
        path: ".lore/lines/triage-experiment/agents/reviewer.md",
        sets: { model: "claude-opus-5-5" },
        settings: { ...REVIEWER_BELOW, model: "claude-opus-5-5" },
      },
      extended: {
        source: "extension",
        path: ".lore/lines/triage-experiment/agents/reviewer.extra.md",
        sets: {},
        settings: {
          ...REVIEWER_BELOW,
          prompt: "Review the diff.\n\nCheck our naming rules.",
        },
      },
    });
  });

  it("refuses .lore/lines/triage-experiment/agents/reviewer.md when .lore/agents/reviewer.md already sets reviewer", () => {
    const overlay = overlayOf({
      ".lore/agents/reviewer.md": "---\nmodel: claude-opus-5-5\n---\n",
      ".lore/lines/triage-experiment/agents/reviewer.md": HELPER_TEXT,
    });

    expect({
      sets: overlay.agents.get("reviewer")?.sets,
      refused: overlay.refused,
    }).toEqual({
      sets: { model: "claude-opus-5-5" },
      refused: [
        {
          path: ".lore/lines/triage-experiment/agents/reviewer.md",
          reason: "reviewer is already set by .lore/agents/reviewer.md",
        },
      ],
    });
  });
  it("appends .lore/agents/reviewer.extra.md to the inherited prompt when .lore/agents/reviewer.md beside it is refused for its unknown key modle", () => {
    const overlay = overlayOf({
      ".lore/agents/reviewer.md": "---\nmodle: claude-opus-5-5\n---\n",
      ".lore/agents/reviewer.extra.md": "Check our naming rules.",
    });

    expect({
      agent: overlay.agents.get("reviewer"),
      refused: overlay.refused.map((file) => file.path),
    }).toEqual({
      agent: {
        source: "extension",
        path: ".lore/agents/reviewer.extra.md",
        sets: {},
        settings: {
          ...REVIEWER_BELOW,
          prompt: "Review the diff.\n\nCheck our naming rules.",
        },
      },
      refused: [".lore/agents/reviewer.md"],
    });
  });

  it("refuses .lore/lines/second-line/agents/triager.md when .lore/lines/first-line/agents/triager.md already sets triager", () => {
    const overlay = overlayOf({
      ".lore/lines/first-line/agents/triager.md": HELPER_TEXT,
      ".lore/lines/second-line/agents/triager.md":
        "---\nimage: acme/agent:3\ntimeout_minutes: 20\n---\nHelp differently.\n",
    });

    expect({
      agent: overlay.agents.get("triager"),
      refused: overlay.refused,
    }).toEqual({
      agent: {
        source: "new",
        path: ".lore/lines/first-line/agents/triager.md",
        sets: HELPER,
        settings: HELPER,
      },
      refused: [
        {
          path: ".lore/lines/second-line/agents/triager.md",
          reason:
            "triager is already set by .lore/lines/first-line/agents/triager.md",
        },
      ],
    });
  });

  it("keeps ${LORE_DB_PASSWORD} in .lore/agents/reviewer.extra.md as the text it appends to the prompt", () => {
    const overlay = overlayOf({
      ".lore/agents/reviewer.extra.md": "Never print ${LORE_DB_PASSWORD}.",
    });

    expect({
      prompt: overlay.agents.get("reviewer")?.settings.prompt,
      refused: overlay.refused,
    }).toEqual({
      prompt: "Review the diff.\n\nNever print ${LORE_DB_PASSWORD}.",
      refused: [],
    });
  });

  it("refuses .lore/skills/acme-review.yaml, a skills file that is not markdown, under its path in the repository", () => {
    const overlay = overlayOf({
      ".lore/skills/acme-review.yaml": "name: acme-review\n",
    });

    expect({ skills: overlay.skills.size, refused: overlay.refused }).toEqual({
      skills: 0,
      refused: [
        {
          path: ".lore/skills/acme-review.yaml",
          reason: "Lore does not read this path: skills/ holds <name>.md",
        },
      ],
    });
  });

  it("leaves the layers below as they were when a repository overrides reviewer and the line code-review, so no other repository gets its settings", () => {
    const before = structuredClone([...BELOW.agents]);

    overlayOf({
      ".lore/agents/reviewer.md":
        "---\nmodel: claude-opus-5-5\nconfig:\n  env:\n    TRACE: verbose\n---\nReview it our way.\n",
      ".lore/agents/acme-helper.md": HELPER_TEXT,
      ".lore/lines/code-review/assembly-line.yaml": lineText(
        "code-review",
        "acme-helper",
      ),
    });

    expect({
      agents: [...BELOW.agents],
      pipelines: BELOW.pipelines,
      skills: [...BELOW.skills.keys()],
    }).toEqual({
      agents: before,
      pipelines: ["code-review"],
      skills: ["tdd-start"],
    });
  });

  it("reads .lore/lines/code-review/assembly-line.yaml, named like a line the layers below hold, as the repository's own version of code-review beside the new line triage-experiment", () => {
    const overlay = overlayOf({
      ".lore/lines/code-review/assembly-line.yaml": lineText(
        "code-review",
        "reviewer",
      ),
      ".lore/lines/triage-experiment/assembly-line.yaml": lineText(
        "triage-experiment",
        "reviewer",
      ),
    });

    expect({
      lineIds: overlay.lineIds,
      replacingLineIds: overlay.replacingLineIds,
      refused: overlay.refused,
    }).toEqual({
      lineIds: ["code-review", "triage-experiment"],
      replacingLineIds: ["code-review"],
      refused: [],
    });
  });

  it.each([
    ".lore/lines/agent-skills/assembly-line.yaml",
    ".lore/lines/.hidden/assembly-line.yaml",
    ".lore/lines/triage-experiment/assembly-line.yml",
    ".lore/lines/triage-experiment/pipeline.yaml",
  ])("refuses %s as a path Lore does not read", (path) => {
    const overlay = overlayOf({
      [path]: lineText("triage-experiment", "reviewer"),
    });

    expect({
      lines: overlay.pipelines.length,
      refused: overlay.refused,
    }).toEqual({
      lines: 0,
      refused: [
        {
          path,
          reason:
            "Lore does not read this path: .lore/lines/ holds <line>/assembly-line.yaml and <line>/agents/<name>.md, and no line is named skills, agent-skills or docs",
        },
      ],
    });
  });

  it.each([
    ["skills/acme-review.md", ACME_REVIEW_TEXT],
    ["skills/Bad_Name.md", skillText("Bad", "Bad.")],
    ["skills/acme.md", "# Acme\nNo help."],
    ["skills/acme/SKILL.md", skillText("Acme", "Acme.")],
    [
      "triage-experiment/assembly-line.yaml",
      lineText("triage-experiment", "reviewer"),
    ],
    [
      "triage-experiment/assembly-line.yaml",
      lineText("triage-experiment", "nobody-home"),
    ],
    [
      "triage-experiment/assembly-line.yaml",
      lineText("another-name", "reviewer"),
    ],
  ])(
    "refuses or reads %s for the reason the organisation pack gives at that path",
    (path, text) => {
      const inRepo = path.startsWith("skills/")
        ? `.lore/${path}`
        : `.lore/lines/${path}`;
      const organisation = packOverlay({
        files: [{ path, text }],
        shipped: BELOW,
        env: {},
      });
      const repository = overlayOf({ [inRepo]: text });

      expect({
        skills: [...repository.skills.keys()],
        lineIds: repository.lineIds,
        reasons: repository.refused.map((refusal) => refusal.reason),
      }).toEqual({
        skills: [...organisation.skills.keys()],
        lineIds: organisation.lineIds,
        reasons: organisation.refused.map((refusal) => refusal.reason),
      });
    },
  );
});

describe("isRepoPackFile", () => {
  it.each([
    ".lore/agents/reviewer.md",
    ".lore/agents/reviewer.extra.md",
    ".lore/skills/acme-review.md",
    ".lore/lines/triage-experiment/assembly-line.yaml",
    ".lore/lines/triage-experiment/agents/triager.md",
    ".lore/lines/notes.yml",
  ])("takes %s", (path) => {
    expect(isRepoPackFile(path)).toBe(true);
  });

  it.each([
    ".lore/test-commands.yml",
    ".lore/dod.md",
    ".lore/ingest.yml",
    ".lore/agents/reviewer.txt",
    "lore/agents/reviewer.md",
    "docs/.lore/agents/reviewer.md",
    "triage/assembly-line.yaml",
  ])("leaves %s", (path) => {
    expect(isRepoPackFile(path)).toBe(false);
  });
});

const FLOOR_STATIONS = new Set(["post-comment"]);

function overlayWithFloor(files: Record<string, string>) {
  return repoPackOverlay({
    files: Object.entries(files).map(([path, text]) => ({ path, text })),
    below: BELOW,
    loreValues: LORE_VALUES,
    floorStations: FLOOR_STATIONS,
  });
}

const TRIAGE_FILE = ".lore/lines/triage-experiment/assembly-line.yaml";
const SECOND_FILE = ".lore/lines/second-experiment/assembly-line.yaml";

describe("repoPackOverlay of a repository's new lines", () => {
  it.each([
    [
      "schedules:",
      "schedules:\n  nightly:\n    cron: 0 3 * * *\n    payload: {}\n",
    ],
    ["archive:", "archive:\n  lines:\n    - code-review\n"],
    [
      "start.on:",
      "line:\n  start:\n    on:\n      - github.issue.opened\n    args: {}\n",
    ],
  ])(
    "refuses the line triage-experiment for carrying %s, and still loads second-experiment beside it",
    (key, extra) => {
      const text = lineText("triage-experiment", "reviewer");
      const carrying =
        key === "start.on:" ? text.replace("line:\n", extra) : text + extra;
      const overlay = overlayWithFloor({
        [TRIAGE_FILE]: carrying,
        [SECOND_FILE]: lineText("second-experiment", "reviewer"),
      });

      expect({
        lineIds: overlay.lineIds,
        refused: overlay.refused,
      }).toEqual({
        lineIds: ["second-experiment"],
        refused: [
          {
            path: TRIAGE_FILE,
            reason: `a repository line cannot carry \`${key}\`: it would act on the whole floor, and no Lore loop, tick or event starts a repository line`,
          },
        ],
      });
    },
  );

  it("refuses the line triage-experiment for naming ghost-station, which its file does not declare and the floor does not hold", () => {
    const overlay = overlayWithFloor({
      [TRIAGE_FILE]: lineText("triage-experiment", "reviewer").replace(
        "      station: work\n",
        "      station: ghost-station\n",
      ),
    });

    expect({ lineIds: overlay.lineIds, refused: overlay.refused }).toEqual({
      lineIds: [],
      refused: [
        {
          path: TRIAGE_FILE,
          reason:
            "the line names the station ghost-station, which the file does not declare and the floor does not hold",
        },
      ],
    });
  });

  it("refuses the repository's version of code-review for carrying schedules:, as it refuses a new line", () => {
    const path = ".lore/lines/code-review/assembly-line.yaml";
    const overlay = overlayWithFloor({
      [path]:
        lineText("code-review", "reviewer") +
        "schedules:\n  nightly:\n    cron: 0 3 * * *\n    payload: {}\n",
    });

    expect({ lineIds: overlay.lineIds, refused: overlay.refused }).toEqual({
      lineIds: [],
      refused: [
        {
          path,
          reason:
            "a repository's version of a line cannot carry `schedules:`: it would act on the whole floor",
        },
      ],
    });
  });

  it("refuses the repository's version of implementation-loop that holds await-ci and leaves out await-pr and sync-pr, naming both", () => {
    const path = ".lore/lines/implementation-loop/assembly-line.yaml";
    const overlay = repoPackOverlay({
      files: [
        {
          path,
          text: lineText("implementation-loop", "reviewer")
            .replace("entry: work", "entry: await-ci")
            .replaceAll("- id: work", "- id: await-ci")
            .replaceAll("from: work", "from: await-ci")
            .replaceAll("to: work", "to: await-ci"),
        },
      ],
      below: { ...BELOW, pipelines: ["code-review", "implementation-loop"] },
      loreValues: LORE_VALUES,
    });

    expect({ lineIds: overlay.lineIds, refused: overlay.refused }).toEqual({
      lineIds: [],
      refused: [
        {
          path,
          reason:
            "the line leaves out the station await-pr, which Lore answers by name for implementation-loop; the line leaves out the station sync-pr, which Lore answers by name for implementation-loop",
        },
      ],
    });
  });

  it("lets the line triage-experiment name post-comment, a station the floor holds, and work, one its file declares", () => {
    const overlay = overlayWithFloor({
      [TRIAGE_FILE]: lineText("triage-experiment", "reviewer").replace(
        "    - id: done\n",
        "    - id: done\n      station: post-comment\n",
      ),
    });

    expect({ lineIds: overlay.lineIds, refused: overlay.refused }).toEqual({
      lineIds: ["triage-experiment"],
      refused: [],
    });
  });
});
