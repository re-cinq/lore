import { describe, expect, it } from "vitest";
import type { AgentDefinitionBody, AgentSettings } from "@re-cinq/floor-client";
import { variantOf } from "./repo-agent-variant.js";
import { floorSettingsOf } from "./floor-agent-settings.js";
import { SHIPPED_REVIEWER } from "./pack-fakes.fixtures.js";
import { repoPackOverlay } from "./repo-pack-loader.js";
import { repoVariantFiles } from "./export-repo-variants.js";

const DEFAULT: AgentSettings = {
  ...floorSettingsOf(SHIPPED_REVIEWER),
  prompt: "Review the diff.",
};

function rowOf(
  id: string,
  variants: Record<string, Partial<AgentSettings>>,
): { id: string; body: AgentDefinitionBody } {
  return { id, body: { settings: DEFAULT, variants } };
}

describe("repoVariantFiles", () => {
  it("writes a file holding only model when the reviewer variant of acme/widgets sets claude-opus-5-5 alone", () => {
    expect(
      repoVariantFiles([
        rowOf("reviewer", {
          "github.com/acme/widgets": { model: "claude-opus-5-5" },
        }),
      ]),
    ).toEqual([
      {
        repo: "acme/widgets",
        files: [
          {
            path: ".lore/agents/reviewer.md",
            content: "---\nmodel: claude-opus-5-5\n---\n",
          },
        ],
        refused: [],
      },
    ]);
  });

  it("writes model_fallback gemini-3.1-pro-preview when the reviewer variant of acme/widgets sets that modelFallback alone", () => {
    const [entry] = repoVariantFiles([
      rowOf("reviewer", {
        "github.com/acme/widgets": { modelFallback: "gemini-3.1-pro-preview" },
      }),
    ]);

    expect(entry?.files).toEqual([
      {
        path: ".lore/agents/reviewer.md",
        content: "---\nmodel_fallback: gemini-3.1-pro-preview\n---\n",
      },
    ]);
  });

  it("leaves the prompt out when the variant copies the organisation default's", () => {
    expect(
      repoVariantFiles([
        rowOf("reviewer", {
          "github.com/acme/widgets": {
            model: "claude-opus-5-5",
            prompt: "Review the diff.",
          },
        }),
      ])[0].files,
    ).toEqual([
      {
        path: ".lore/agents/reviewer.md",
        content: "---\nmodel: claude-opus-5-5\n---\n",
      },
    ]);
  });

  it("writes the prompt as the body under an empty frontmatter when only the prompt differs", () => {
    expect(
      repoVariantFiles([
        rowOf("reviewer", {
          "github.com/acme/widgets": { prompt: "Be strict.\n" },
        }),
      ])[0].files,
    ).toEqual([
      { path: ".lore/agents/reviewer.md", content: "---\n\n---\nBe strict.\n" },
    ]);
  });

  it("yields no file for acme/widgets when its variant repeats the organisation default's prompt and nothing else", () => {
    expect(
      repoVariantFiles([
        rowOf("reviewer", {
          "github.com/acme/widgets": { prompt: "Review the diff." },
        }),
      ]),
    ).toEqual([{ repo: "acme/widgets", files: [], refused: [] }]);
  });

  it("names the repository in lower case without the host and groups its agents by name", () => {
    expect(
      repoVariantFiles([
        rowOf("triager", { "github.com/Acme/Widgets": { model: "m1" } }),
        rowOf("reviewer", {
          "github.com/Acme/Widgets": { model: "m2" },
          "github.com/acme/gadgets": { model: "m3" },
        }),
      ]).map((entry) => [entry.repo, entry.files.map((file) => file.path)]),
    ).toEqual([
      ["acme/gadgets", [".lore/agents/reviewer.md"]],
      ["acme/widgets", [".lore/agents/reviewer.md", ".lore/agents/triager.md"]],
    ]);
  });

  it("refuses the file of a variant whose cache write price a file cannot hold, and writes the others", () => {
    const [entry] = repoVariantFiles([
      rowOf("reviewer", {
        "github.com/acme/widgets": {
          prices: {
            m: {
              inputPerMillion: 1,
              outputPerMillion: 2,
              cacheWritePerMillion: 3,
            },
          },
        },
      }),
      rowOf("triager", { "github.com/acme/widgets": { model: "m1" } }),
    ]);

    expect({
      paths: entry.files.map((file) => file.path),
      refused: entry.refused.map((refusal) => refusal.startsWith("reviewer")),
    }).toEqual({ paths: [".lore/agents/triager.md"], refused: [true] });
  });

  it("loads each file back as the variant it was written from, minus a prompt equal to the default", () => {
    const variants: Partial<AgentSettings>[] = [
      { model: "claude-opus-5-5", modelFallback: "gemini-3.1-pro-preview" },
      { image: "acme/agent:2", timeoutMinutes: 12, prompt: "Be strict.\n" },
      {
        model: "gemini-4-carbon",
        prompt: "Review the diff.",
        prices: {
          "gemini-4-carbon": {
            inputPerMillion: 4,
            outputPerMillion: 20,
            cacheReadPerMillion: 0.4,
          },
        },
        config: { max_turns: 50, env: { A: "b" } },
      },
    ];
    const loaded = variants.map((variant) => {
      const [entry] = repoVariantFiles([
        rowOf("reviewer", { "github.com/acme/widgets": variant }),
      ]);
      const overlay = repoPackOverlay({
        files: entry.files.map((file) => ({
          path: file.path,
          text: file.content,
        })),
        loreValues: {},
        below: {
          pipelines: [],
          agents: new Map([["reviewer", SHIPPED_REVIEWER]]) as never,
          skills: new Map(),
        },
      });

      return variantOf(overlay.agents.get("reviewer")!);
    });

    expect(loaded).toEqual([
      { model: "claude-opus-5-5", modelFallback: "gemini-3.1-pro-preview" },
      { image: "acme/agent:2", timeoutMinutes: 12, prompt: "Be strict.\n" },
      {
        model: "gemini-4-carbon",
        prices: variants[2].prices,
        config: { max_turns: 50, env: { A: "b" } },
      },
    ]);
  });
});
