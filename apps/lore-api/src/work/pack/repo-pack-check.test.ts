import { describe, expect, it } from "vitest";
import type { FloorAgents } from "@re-cinq/lore-shared/project/agents/pipeline-agents.js";
import type { CheckRunInput } from "@re-cinq/lore-shared/project/lib/github-port.js";
import { packOverlay, type ShippedCatalog } from "./pack-loader.js";
import {
  checkRepoPack,
  layersBelow,
  type RepoPackCheckDeps,
} from "./repo-pack-check.js";
import {
  ACME_REVIEW_TEXT,
  CODE_REVIEW_PIPELINE_TEXT,
  SHIPPED_REVIEWER,
  SHIPPED_TDD_START,
  TRIAGE_AGENT_TEXT,
  TRIAGE_PIPELINE_TEXT,
} from "./pack-fakes.fixtures.js";

const SHIPPED: ShippedCatalog = {
  pipelines: ["code-review"],
  agents: new Map([["reviewer", SHIPPED_REVIEWER]]) as FloorAgents,
  skills: new Map([["tdd-start", SHIPPED_TDD_START]]),
};
const PULL = { repo: "acme/widgets", pullNumber: 7 };
const MODEL_ONLY = "---\nmodel: claude-opus-5-5\n---\n";

function fakeCheck(files: Record<string, string>, changed: string[]) {
  const checks: { repo: string; input: CheckRunInput }[] = [];
  const asked: string[] = [];
  const deps: RepoPackCheckDeps = {
    loreValues: {},
    headOf: async (repo, pullNumber) => {
      asked.push(`pull ${repo} ${pullNumber}`);

      return repo === "acme/widgets" && pullNumber === 7 ? "beef123" : null;
    },
    changedPaths: async (repo, pullNumber) => {
      asked.push(`changed ${repo} ${pullNumber}`);

      return pullNumber === 7
        ? changed
        : Promise.reject(new Error("Not Found"));
    },
    reader: {
      headCommit: async (repo) => {
        asked.push(`head ${repo}`);

        return "default-head";
      },
      tree: async (repo, commit) => {
        asked.push(`tree ${repo} ${commit}`);

        return Object.keys(files);
      },
      fileText: async (repo, path, commit) => {
        asked.push(`file ${repo} ${path} ${commit}`);

        return files[path] === "UNREADABLE"
          ? Promise.reject(new Error("HTTP 502"))
          : files[path];
      },
    },
    below: async () => SHIPPED,
    upsertCheckRun: async (repo, input) => {
      checks.push({ repo, input });
    },
  };

  return { deps, checks, asked };
}

describe("checkRepoPack", () => {
  it("publishes a failed lore/pack check on beef123 naming .lore/agents/reviewer.md and its reason when the pull request adds it with the unknown key modle", async () => {
    const { deps, checks } = fakeCheck(
      { ".lore/agents/reviewer.md": "---\nmodle: claude-opus-5-5\n---\n" },
      [".lore/agents/reviewer.md"],
    );

    const result = await checkRepoPack(deps, PULL);

    expect({ result, checks }).toEqual({
      result: {
        status: "failed",
        refused: [
          {
            path: ".lore/agents/reviewer.md",
            reason: expect.stringContaining("modle"),
          },
        ],
      },
      checks: [
        {
          repo: "acme/widgets",
          input: {
            headSha: "beef123",
            name: "lore/pack",
            title: "Lore pack",
            status: "completed",
            conclusion: "failure",
            summary: expect.stringMatching(
              /^Lore refuses 1 file of `\.lore\/` at this commit\. A refused file is skipped when the pull request merges\.\n\n- `\.lore\/agents\/reviewer\.md`: .*modle/,
            ),
          },
        },
      ],
    });
  });

  it("passes .lore/agents/reviewer.md naming ${LORE_AGENT_IMAGE} when Lore sets it, and fails it naming the unset value when Lore does not", async () => {
    const path = ".lore/agents/reviewer.md";
    const files = { [path]: "---\nimage: ${LORE_AGENT_IMAGE}\n---\n" };
    const set = fakeCheck(files, [path]);
    const unset = fakeCheck(files, [path]);

    const passed = await checkRepoPack(
      {
        ...set.deps,
        loreValues: { LORE_AGENT_IMAGE: "ghcr.io/re-cinq/lore-agent:3ef9f8a" },
      },
      PULL,
    );
    const failed = await checkRepoPack(unset.deps, PULL);

    expect({ passed, failed }).toEqual({
      passed: { status: "passed", refused: [] },
      failed: {
        status: "failed",
        refused: [
          {
            path,
            reason:
              "${LORE_AGENT_IMAGE} is not set on this Lore install, so Lore has no value to fill in",
          },
        ],
      },
    });
  });

  it("publishes a passed lore/pack check counting 2 agents, 1 skill and 1 line when every pack file is accepted", async () => {
    const { deps, checks } = fakeCheck(
      {
        ".lore/agents/reviewer.md": MODEL_ONLY,
        ".lore/skills/acme-review.md": ACME_REVIEW_TEXT,
        ".lore/lines/triage/assembly-line.yaml": TRIAGE_PIPELINE_TEXT,
        ".lore/lines/triage/agents/triager.md": TRIAGE_AGENT_TEXT,
      },
      [".lore/skills/acme-review.md"],
    );

    const result = await checkRepoPack(deps, PULL);

    expect({ result, check: checks.map(({ input }) => input) }).toEqual({
      result: { status: "passed", refused: [] },
      check: [
        {
          headSha: "beef123",
          name: "lore/pack",
          title: "Lore pack",
          status: "completed",
          conclusion: "success",
          summary:
            "Lore accepts every file of `.lore/` at this commit: 2 agents, 1 skill, 1 line.",
        },
      ],
    });
  });

  it("passes .lore/lines/code-review/assembly-line.yaml, the repository's own version of the shipped line code-review, counting it as 1 line", async () => {
    const path = ".lore/lines/code-review/assembly-line.yaml";
    const { deps, checks } = fakeCheck(
      {
        [path]: CODE_REVIEW_PIPELINE_TEXT,
      },
      [path],
    );

    const result = await checkRepoPack(deps, PULL);

    expect({
      result,
      summary: checks.map(({ input }) => input.summary),
    }).toEqual({
      result: { status: "passed", refused: [] },
      summary: [
        "Lore accepts every file of `.lore/` at this commit: 0 agents, 0 skills, 1 line.",
      ],
    });
  });

  it("publishes no check and reads no file when the pull request touches src/a.ts and .lore/test-commands.yml alone", async () => {
    const { deps, checks, asked } = fakeCheck(
      { ".lore/agents/reviewer.md": "---\nmodle: x\n---\n" },
      ["src/a.ts", ".lore/test-commands.yml"],
    );

    const result = await checkRepoPack(deps, PULL);

    expect({ result, checks, asked }).toEqual({
      result: { status: "untouched", refused: [] },
      checks: [],
      asked: ["pull acme/widgets 7", "changed acme/widgets 7"],
    });
  });

  it("checks a pull request that changes src/a.ts beside .lore/agents/reviewer.md", async () => {
    const { deps, checks } = fakeCheck(
      { ".lore/agents/reviewer.md": MODEL_ONLY },
      ["src/a.ts", ".lore/agents/reviewer.md"],
    );

    const result = await checkRepoPack(deps, PULL);

    expect({ status: result.status, checked: checks.length }).toEqual({
      status: "passed",
      checked: 1,
    });
  });

  it("reads pull request 8 and nothing more when acme/widgets does not have it", async () => {
    const { deps, asked } = fakeCheck({}, []);

    await checkRepoPack(deps, { ...PULL, pullNumber: 8 });

    expect(asked).toEqual(["pull acme/widgets 8"]);
  });

  it("answers unknown and publishes nothing for pull request 8, which acme/widgets does not have", async () => {
    const { deps, checks } = fakeCheck(
      { ".lore/agents/reviewer.md": MODEL_ONLY },
      [".lore/agents/reviewer.md"],
    );

    const result = await checkRepoPack(deps, { ...PULL, pullNumber: 8 });

    expect({ result, checks }).toEqual({
      result: { status: "unknown", refused: [] },
      checks: [],
    });
  });

  it("reads the folder at the pull request's head beef123 and never asks for a branch head", async () => {
    const { deps, asked } = fakeCheck(
      { ".lore/agents/reviewer.md": MODEL_ONLY },
      [".lore/agents/reviewer.md"],
    );

    await checkRepoPack(deps, PULL);

    expect(asked).toEqual([
      "pull acme/widgets 7",
      "changed acme/widgets 7",
      "tree acme/widgets beef123",
      "file acme/widgets .lore/agents/reviewer.md beef123",
    ]);
  });

  it("fails for .lore/skills/acme.md, a refused file the pull request did not touch, because the whole folder is linted", async () => {
    const { deps, checks } = fakeCheck(
      {
        ".lore/agents/reviewer.md": MODEL_ONLY,
        ".lore/skills/acme.md": "# Acme\nNo help.",
      },
      [".lore/agents/reviewer.md"],
    );

    const result = await checkRepoPack(deps, PULL);

    expect({
      result,
      conclusion: checks[0]?.input.conclusion,
    }).toEqual({
      result: {
        status: "failed",
        refused: [
          {
            path: ".lore/skills/acme.md",
            reason:
              "acme must carry a lore-help block with a Summary and a Usage line",
          },
        ],
      },
      conclusion: "failure",
    });
  });

  it("fails naming .lore/agents/reviewer.md as a file that could not be read, beside a refused skill, each on its own line", async () => {
    const { deps, checks } = fakeCheck(
      {
        ".lore/agents/reviewer.md": "UNREADABLE",
        ".lore/skills/acme.md": "# Acme\nNo help.",
      },
      [".lore/agents/reviewer.md"],
    );

    await checkRepoPack(deps, PULL);

    expect(checks[0]?.input.summary).toBe(
      [
        "Lore refuses 2 files of `.lore/` at this commit. A refused file is skipped when the pull request merges.",
        "",
        "- `.lore/agents/reviewer.md`: could not be read: HTTP 502",
        "- `.lore/skills/acme.md`: acme must carry a lore-help block with a Summary and a Usage line",
      ].join("\n"),
    );
  });

  it("lists the refused .lore/agents/reviewer.md before the unreadable .lore/skills/acme.md, in path order", async () => {
    const { deps } = fakeCheck(
      {
        ".lore/skills/acme.md": "UNREADABLE",
        ".lore/agents/reviewer.md": "---\nmodle: claude-opus-5-5\n---\n",
      },
      [".lore/agents/reviewer.md"],
    );

    const result = await checkRepoPack(deps, PULL);

    expect(result.refused.map(({ path }) => path)).toEqual([
      ".lore/agents/reviewer.md",
      ".lore/skills/acme.md",
    ]);
  });

  it("passes with nothing counted when the pull request removes the last pack file", async () => {
    const { deps, checks } = fakeCheck({}, [".lore/agents/reviewer.md"]);

    const result = await checkRepoPack(deps, PULL);

    expect({ result, summary: checks[0]?.input.summary }).toEqual({
      result: { status: "passed", refused: [] },
      summary:
        "Lore accepts every file of `.lore/` at this commit: 0 agents, 0 skills, 0 lines.",
    });
  });
});

describe("layersBelow", () => {
  const organisation = packOverlay({
    files: [
      { path: "triage/assembly-line.yaml", text: TRIAGE_PIPELINE_TEXT },
      { path: "triage/agents/triager.md", text: TRIAGE_AGENT_TEXT },
      {
        path: "code-review/agents/reviewer.extra.md",
        text: "Check our naming rules.",
      },
      { path: "skills/acme-review.md", text: ACME_REVIEW_TEXT },
    ],
    shipped: SHIPPED,
    env: {},
  });

  it("puts the organisation pack's line triage, agent triager, extended reviewer and skill acme-review over what Lore ships", () => {
    const below = layersBelow(SHIPPED, organisation);

    expect({
      pipelines: below.pipelines,
      agents: [...below.agents.keys()],
      reviewer: below.agents.get("reviewer")?.prompt,
      skills: [...below.skills.keys()],
    }).toEqual({
      pipelines: ["code-review", "triage"],
      agents: ["reviewer", "triager"],
      reviewer: "Review the diff.\n\nCheck our naming rules.",
      skills: ["tdd-start", "acme-review"],
    });
  });

  it("answers what Lore ships when the install has no organisation pack", () => {
    expect(layersBelow(SHIPPED, null)).toEqual(SHIPPED);
  });

  it("names the line code-review once when the organisation pack holds its own version of it", () => {
    const own = packOverlay({
      files: [
        {
          path: "code-review/assembly-line.yaml",
          text: TRIAGE_PIPELINE_TEXT.replace(
            "id: triage",
            "id: code-review",
          ).replace("agent_definition: triager", "agent_definition: reviewer"),
        },
      ],
      shipped: SHIPPED,
      env: {},
    });

    expect(layersBelow(SHIPPED, own).pipelines).toEqual(["code-review"]);
  });
});
