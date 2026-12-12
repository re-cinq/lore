import { describe, it, expect } from "vitest";
import {
  agentValueSources,
  type SourceFile,
  type ValueSourcesInput,
} from "./agent-value-sources.js";

const shipped = {
  model: "claude-sonnet-5-5",
  timeoutMinutes: 45,
  prompt: "Review the pull request.",
  image: "ghcr.io/re-cinq/agent:1",
  config: { skills: ["lore-context"], env: { MODE: "strict" } },
};

const repositoryFile: SourceFile = {
  repo: "acme/widgets",
  path: ".lore/agents/reviewer.md",
  commit: "9a7b72d",
};

const packFile: SourceFile = {
  repo: "acme/lore-pack",
  path: "code-review/agents/reviewer.md",
  commit: "4f1c2aa",
};

const lore = { layer: "lore", file: null } as const;
const repositoryWithFile = {
  layer: "repository",
  file: repositoryFile,
} as const;

function inputWith(overrides: Partial<ValueSourcesInput>): ValueSourcesInput {
  return {
    settings: shipped,
    variant: null,
    shipped,
    repositoryFile: null,
    packFile: null,
    baseImage: null,
    ...overrides,
  };
}

describe("agentValueSources", () => {
  it("answers lore for every key when the agent equals what Lore ships and no file touches it", () => {
    expect(agentValueSources(inputWith({}))).toEqual({
      model: lore,
      timeout_minutes: lore,
      prompt: lore,
      image: lore,
      "config.skills": lore,
      "config.env": lore,
    });
  });

  it("answers repository with the repository file for model when the variant sets model only", () => {
    expect(
      agentValueSources(
        inputWith({ variant: { model: "claude-opus-5-5" }, repositoryFile }),
      ),
    ).toEqual({
      model: repositoryWithFile,
      timeout_minutes: lore,
      prompt: lore,
      image: lore,
      "config.skills": lore,
      "config.env": lore,
    });
  });

  it("answers repository for config.env and lore for config.skills when the variant sets config.env only", () => {
    expect(
      agentValueSources(
        inputWith({
          variant: { config: { env: { MODE: "lenient" } } },
          repositoryFile,
        }),
      ),
    ).toMatchObject({
      "config.env": repositoryWithFile,
      "config.skills": lore,
    });
  });

  it("answers repository with the repository file for model_fallback when the variant sets modelFallback gemini-3.1-pro-preview only", () => {
    expect(
      agentValueSources(
        inputWith({
          variant: { modelFallback: "gemini-3.1-pro-preview" },
          repositoryFile,
        }),
      ),
    ).toMatchObject({ model: lore, model_fallback: repositoryWithFile });
  });

  it("answers repository with no file for model when the variant was saved in the web UI", () => {
    expect(
      agentValueSources(inputWith({ variant: { model: "claude-opus-5-5" } })),
    ).toMatchObject({ model: { layer: "repository", file: null } });
  });

  it("answers repository with the extension file for prompt when the variant extends the prompt", () => {
    const extraFile = {
      ...repositoryFile,
      path: ".lore/agents/reviewer.extra.md",
    };

    expect(
      agentValueSources(
        inputWith({
          variant: { prompt: "Review the pull request. Be terse." },
          repositoryFile: extraFile,
        }),
      ),
    ).toMatchObject({ prompt: { layer: "repository", file: extraFile } });
  });

  it("answers repository for timeout_minutes when the variant sets timeoutMinutes 90", () => {
    expect(
      agentValueSources(
        inputWith({ variant: { timeoutMinutes: 90 }, repositoryFile }),
      ),
    ).toMatchObject({ timeout_minutes: repositoryWithFile });
  });

  it("answers organisation-pack with the pack file for prompt and lore for model when the pack changed the prompt", () => {
    expect(
      agentValueSources(
        inputWith({
          settings: { ...shipped, prompt: "Review for acme." },
          packFile,
        }),
      ),
    ).toMatchObject({
      prompt: { layer: "organisation-pack", file: packFile },
      model: lore,
    });
  });

  it("answers organisation-pack for every key when Lore ships no such agent and the pack supplies it", () => {
    const packLayer = { layer: "organisation-pack", file: packFile };

    expect(
      agentValueSources(inputWith({ shipped: undefined, packFile })),
    ).toEqual({
      model: packLayer,
      timeout_minutes: packLayer,
      prompt: packLayer,
      image: packLayer,
      "config.skills": packLayer,
      "config.env": packLayer,
    });
  });

  it("answers organisation with no file for model when it differs from shipped and no pack supplies the agent", () => {
    expect(
      agentValueSources(
        inputWith({ settings: { ...shipped, model: "claude-opus-5-5" } }),
      ),
    ).toMatchObject({ model: { layer: "organisation", file: null } });
  });

  it("answers repository with no file for image when baseImage is set and the variant sets no image", () => {
    expect(
      agentValueSources(inputWith({ baseImage: "ghcr.io/acme/base:2" })),
    ).toMatchObject({ image: { layer: "repository", file: null } });
  });

  it("answers repository with no file for image when baseImage is set and .lore/agents/reviewer.md sets model only", () => {
    expect(
      agentValueSources(
        inputWith({
          baseImage: "ghcr.io/acme/base:2",
          variant: { model: "claude-opus-5-5" },
          repositoryFile,
        }),
      ),
    ).toMatchObject({
      model: repositoryWithFile,
      image: { layer: "repository", file: null },
    });
  });

  it("answers repository with the repository file for image when baseImage is set and the variant sets image", () => {
    expect(
      agentValueSources(
        inputWith({
          baseImage: "ghcr.io/acme/base:2",
          variant: { image: "ghcr.io/acme/agent:3" },
          repositoryFile,
        }),
      ),
    ).toMatchObject({ image: repositoryWithFile });
  });

  it("answers lore for image when baseImage is null and the image equals shipped", () => {
    expect(agentValueSources(inputWith({ baseImage: null }))).toMatchObject({
      image: lore,
    });
  });

  it("leaves model out of the answer when neither settings nor variant hold one", () => {
    const { model: _model, ...withoutModel } = shipped;

    expect(
      Object.keys(agentValueSources(inputWith({ settings: withoutModel }))),
    ).not.toContain("model");
  });

  it("answers repository for config.labels when only the variant holds that config key", () => {
    expect(
      agentValueSources(
        inputWith({
          variant: { config: { labels: ["urgent"] } },
          repositoryFile,
        }),
      ),
    ).toMatchObject({ "config.labels": repositoryWithFile });
  });
});
