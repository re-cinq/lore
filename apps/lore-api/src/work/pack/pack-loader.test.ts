import { describe, expect, it } from "vitest";
import type { FloorAgents } from "@re-cinq/lore-shared/project/agents/pipeline-agents.js";
import { parseSkillFile } from "@re-cinq/lore-shared/agent-defaults/skill-file.js";
import { packOverlay, type ShippedCatalog } from "./pack-loader.js";
import { SHIPPED_TDD_START, skillText } from "./pack-fakes.fixtures.js";

const SHIPPED_REVIEWER = {
  image: "agent:1",
  timeout_minutes: 30,
  prompt: "Review the diff.",
};

const SHIPPED: ShippedCatalog = {
  pipelines: ["code-review"],
  agents: new Map([
    ["reviewer", SHIPPED_REVIEWER],
    ["merger", { ...SHIPPED_REVIEWER, prompt: "Merge it." }],
  ]) as FloorAgents,
  skills: new Map([["tdd-start", SHIPPED_TDD_START]]),
};

function pipelineYaml(name: string, agent: string): string {
  return `line:
  id: ${name}
  entry: work
  exit: done
  args:
    repo:
      kind: git
      subject: true
  nodes:
    - id: work
      station: work
      bind:
        target: repo
    - id: done
  edges:
    - from: work
      to: done
      on: success
    - from: work
      to: work
      on: failed
      iteration_max: 1
stations:
  work:
    description: Works the ticket.
    kind: agent
    agent_definition: ${agent}
    conversation: new
    outcomes:
      - success
      - failed
    result_required: true
    needs:
      - name: target
        kind: git
        path: target
    produces: []
`;
}

const ENV = { ACME_IMAGE: "acme/agent:7" };

function overlayOf(files: Record<string, string>) {
  return packOverlay({
    files: Object.entries(files).map(([path, text]) => ({ path, text })),
    shipped: SHIPPED,
    env: ENV,
  });
}

describe("packOverlay", () => {
  describe("packOverlay — what Lore reads beside the floor collection", () => {
    it("refuses acme-flow/agents/acme-worker.md whose config inputs source is nope, and drops acme-worker", () => {
      const overlay = overlayOf({
        "acme-flow/assembly-line.yaml": pipelineYaml(
          "acme-flow",
          "acme-worker",
        ),
        "acme-flow/agents/acme-worker.md":
          "---\nimage: acme/agent:2\ntimeout_minutes: 10\nconfig:\n  inputs:\n    - path: plan.md\n      source: nope\n---\nWork it.\n",
      });

      expect({
        agent: overlay.agents.has("acme-worker"),
        refused: overlay.refused.map((file) => file.path),
      }).toEqual({
        agent: false,
        refused: ["acme-flow/agents/acme-worker.md"],
      });
    });

    it("refuses acme-flow/agents/acme-worker.md whose review_required is the text yes-please", () => {
      const overlay = overlayOf({
        "acme-flow/assembly-line.yaml": pipelineYaml(
          "acme-flow",
          "acme-worker",
        ),
        "acme-flow/agents/acme-worker.md":
          "---\nreview_required: yes-please\nimage: acme/agent:2\ntimeout_minutes: 10\n---\nWork it.\n",
      });

      expect(overlay.refused.map((file) => file.path)).toEqual([
        "acme-flow/agents/acme-worker.md",
      ]);
    });

    it("refuses skills/assembly-line.yaml as a path Lore does not read", () => {
      const overlay = overlayOf({
        "skills/assembly-line.yaml": pipelineYaml("skills", "reviewer"),
      });

      expect({
        lines: overlay.pipelines.length,
        refused: overlay.refused.map((file) => file.path),
      }).toEqual({ lines: 0, refused: ["skills/assembly-line.yaml"] });
    });

    it("reads skills/acme-review.md as the new skill acme-review", () => {
      const text = skillText("Acme review", "Reviews the Acme way.");
      const overlay = overlayOf({ "skills/acme-review.md": text });

      expect({
        skills: [...overlay.skills],
        counts: overlay.counts.skills,
        refused: overlay.refused,
      }).toEqual({
        skills: [
          [
            "acme-review",
            { source: "pack-new", skill: parseSkillFile("acme-review", text) },
          ],
        ],
        counts: 1,
        refused: [],
      });
    });

    it("marks skills/tdd-start.md as a replacement of the shipped tdd-start", () => {
      const overlay = overlayOf({
        "skills/tdd-start.md": skillText("TDD start", "Starts it our way."),
      });

      expect(overlay.skills.get("tdd-start")?.source).toBe("replaced");
    });

    it("refuses skills/Bad_Name.md for its name", () => {
      const overlay = overlayOf({
        "skills/Bad_Name.md": skillText("Bad", "Bad."),
      });

      expect({ skills: overlay.skills.size, refused: overlay.refused }).toEqual(
        {
          skills: 0,
          refused: [
            {
              path: "skills/Bad_Name.md",
              reason:
                "Bad_Name is not a skill name: use lower-case letters, digits and hyphens",
            },
          ],
        },
      );
    });

    it("refuses skills/acme.md without a lore-help block", () => {
      const overlay = overlayOf({ "skills/acme.md": "# Acme\nNo help." });

      expect(overlay.refused).toEqual([
        {
          path: "skills/acme.md",
          reason:
            "acme must carry a lore-help block with a Summary and a Usage line",
        },
      ]);
    });

    it("refuses skills/acme/SKILL.md and skills/pipeline.yaml as paths Lore does not read", () => {
      const overlay = overlayOf({
        "skills/acme/SKILL.md": skillText("Acme", "Acme."),
        "skills/pipeline.yaml": pipelineYaml("skills", "reviewer"),
      });

      expect({
        lines: overlay.pipelines.length,
        skills: overlay.skills.size,
        refused: overlay.refused.map((file) => file.path),
      }).toEqual({
        lines: 0,
        skills: 0,
        refused: ["skills/acme/SKILL.md", "skills/pipeline.yaml"],
      });
    });

    it("ignores agent-skills/skills/tdd-loop/SKILL.md", () => {
      const overlay = overlayOf({
        "agent-skills/skills/tdd-loop/SKILL.md": skillText("TDD", "Loop."),
        "agent-skills/pipeline.yaml": pipelineYaml("agent-skills", "reviewer"),
      });

      expect({
        skills: overlay.skills.size,
        lines: overlay.pipelines.length,
        refused: overlay.refused,
      }).toEqual({ skills: 0, lines: 0, refused: [] });
    });

    it("refuses acme-flow/pipeline.yaml when the folder also holds assembly-line.yaml, and applies assembly-line.yaml", () => {
      const overlay = overlayOf({
        "acme-flow/assembly-line.yaml": pipelineYaml("acme-flow", "reviewer"),
        "acme-flow/pipeline.yaml": pipelineYaml("acme-flow", "merger"),
      });

      expect({
        lineIds: overlay.lineIds,
        pipelines: overlay.pipelines,
        agent: overlay.pipelines[0]?.stations[0]?.body.agentDefinition,
        refused: overlay.refused,
      }).toEqual({
        lineIds: ["acme-flow"],
        pipelines: overlayOf({
          "acme-flow/assembly-line.yaml": pipelineYaml("acme-flow", "reviewer"),
        }).pipelines,
        agent: "reviewer",
        refused: [
          {
            path: "acme-flow/pipeline.yaml",
            reason:
              "the folder acme-flow holds its line twice: assembly-line.yaml is read, so remove pipeline.yaml",
          },
        ],
      });
    });

    it("still reads acme-flow/pipeline.yaml as the line acme-flow when it is alone", () => {
      const overlay = overlayOf({
        "acme-flow/pipeline.yaml": pipelineYaml("acme-flow", "reviewer"),
      });

      expect({
        lineIds: overlay.lineIds,
        pipelines: overlay.pipelines,
        agent: overlay.pipelines[0]?.stations[0]?.body.agentDefinition,
        refused: overlay.refused,
      }).toEqual({
        lineIds: ["acme-flow"],
        pipelines: overlayOf({
          "acme-flow/assembly-line.yaml": pipelineYaml("acme-flow", "reviewer"),
        }).pipelines,
        agent: "reviewer",
        refused: [],
      });
    });
  });
});
