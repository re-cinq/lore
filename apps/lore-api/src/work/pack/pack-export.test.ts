import { describe, expect, it } from "vitest";
import { packExport, type PackExportSources } from "./pack-export.js";

function lineText(id: string, agents: string[]): string {
  const stations = agents
    .map(
      (agent, index) =>
        `  step-${index}:\n    kind: agent\n    agent_definition: ${agent}\n`,
    )
    .join("");

  return `line:\n  id: ${id}\nstations:\n${stations || "  {}\n"}`;
}

const GUARD_SCRIPT = "#!/usr/bin/env bash\necho guard\n";

const SOURCES: PackExportSources = {
  lines: [
    {
      name: "code-review-recheck",
      text: lineText("code-review-recheck", ["review-reader", "recheck-only"]),
    },
    {
      name: "code-review",
      text: lineText("code-review", ["review-reader", "review-product"]),
    },
    {
      name: "implementation-loop",
      text: lineText("implementation-loop", ["loop-dod"]),
    },
    { name: "merge", text: lineText("merge", []) },
  ],
  agents: [
    { name: "loop-dod", text: "---\nimage: x\n---\nDefine done.\n" },
    { name: "recheck-only", text: "---\nimage: x\n---\nRecheck.\n" },
    { name: "review-product", text: "---\nimage: x\n---\nProduct.\n" },
    { name: "review-reader", text: "---\nimage: x\n---\nRead.\n" },
    { name: "runbook", text: "---\nimage: x\n---\nNobody names me.\n" },
  ],
  skills: [{ name: "tdd-start", text: "---\ndescription: tdd\n---\nRed.\n" }],
  agentSkills: [
    { path: "hooks/shared/.lore/guard-tests.sh", text: GUARD_SCRIPT },
    { path: "skills/lore-context/SKILL.md", text: "# context\n" },
  ],
  templates: {
    readme: "# Pack\n\n<!-- lines-and-agents -->\n\nEnd.\n",
    setup: "# Setup\n",
  },
};

describe("packExport", () => {
  const exported = packExport(SOURCES);

  it("puts loop-dod under implementation-loop, the first line that names it", () => {
    expect(exported.get("implementation-loop/agents/loop-dod.md")).toBe(
      "---\nimage: x\n---\nDefine done.\n",
    );
  });

  it("puts an agent two lines name under the alphabetically first of them", () => {
    expect(
      [...exported.keys()].filter((path) => path.endsWith("review-reader.md")),
    ).toEqual(["code-review/agents/review-reader.md"]);
  });

  it("exports no file for runbook, which no line names", () => {
    expect(
      [...exported.keys()].filter((path) => path.includes("runbook")),
    ).toEqual([]);
  });

  it("writes every line's assembly-line.yaml verbatim", () => {
    expect(exported.get("code-review-recheck/assembly-line.yaml")).toBe(
      SOURCES.lines[0].text,
    );
  });

  it("writes skills/tdd-start.md with the shipped text", () => {
    expect(exported.get("skills/tdd-start.md")).toBe(SOURCES.skills[0].text);
  });

  it("copies agent-skills/hooks/shared/.lore/guard-tests.sh unchanged", () => {
    expect(exported.get("agent-skills/hooks/shared/.lore/guard-tests.sh")).toBe(
      GUARD_SCRIPT,
    );
  });

  it("lists code-review and its agents in the README table", () => {
    expect(exported.get("README.md")).toContain(
      "| code-review | review-reader, review-product |",
    );
  });

  it("writes none for a line with no agent", () => {
    expect(exported.get("README.md")).toContain(
      "| merge | none, every step is Lore's own code |",
    );
  });

  it("fills the README placeholder and leaves the setup guide as the template", () => {
    expect({
      placeholderLeft: exported.get("README.md")?.includes("lines-and-agents"),
      setup: exported.get("docs/setup.md"),
    }).toEqual({ placeholderLeft: false, setup: "# Setup\n" });
  });
});
