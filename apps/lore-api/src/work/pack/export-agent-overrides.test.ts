import { describe, expect, it } from "vitest";
import type { AgentDefinitionBody } from "@re-cinq/floor-client";
import { floorSettingsOf } from "./floor-agent-settings.js";
import { SHIPPED_REVIEWER } from "./pack-fakes.fixtures.js";
import { inMemoryExportRepository } from "./export-target.fixtures.js";
import {
  EXPORT_BRANCH,
  exportAgentOverrides,
  type ExportDeps,
} from "./export-agent-overrides.js";

const REVIEWER_FILE = {
  path: ".lore/agents/reviewer.md",
  content: "---\nmodel: claude-opus-5-5\n---\n",
};

function fakeFloorAndGitHub(repos: string[], onboarded = repos) {
  const github = new Map(
    repos.map((repo) => [repo, inMemoryExportRepository(repo)]),
  );
  const deps: ExportDeps = {
    agents: async () => [{ id: "reviewer", body: reviewerBody(repos) }],
    onboardedName: async (repo) => (onboarded.includes(repo) ? repo : null),
    targetFor: async (repo) => github.get(repo)!.target(),
  };

  return { deps, github };
}

function reviewerBody(repos: string[]): AgentDefinitionBody {
  return {
    settings: floorSettingsOf(SHIPPED_REVIEWER),
    variants: Object.fromEntries(
      repos.map((repo) => [`github.com/${repo}`, { model: "claude-opus-5-5" }]),
    ),
  };
}

describe("exportAgentOverrides", () => {
  it("lists the files and opens nothing on a dry run", async () => {
    const { deps, github } = fakeFloorAndGitHub(["acme/widgets"]);

    expect({
      result: await exportAgentOverrides(deps, { dryRun: true }),
      opened: await github.get("acme/widgets")!.opened(EXPORT_BRANCH),
    }).toEqual({
      result: {
        dry_run: true,
        repos: [
          {
            repo: "acme/widgets",
            files: [REVIEWER_FILE],
            pull_url: null,
            skipped: null,
            error: null,
          },
        ],
      },
      opened: [],
    });
  });

  it("commits the reviewer file to lore/export-agent-overrides and opens one pull request on acme/widgets", async () => {
    const { deps, github } = fakeFloorAndGitHub(["acme/widgets"]);
    const widgets = github.get("acme/widgets")!;

    const result = await exportAgentOverrides(deps, { dryRun: false });

    expect({
      pullUrl: result.repos[0].pull_url,
      branch: widgets.branches.get(EXPORT_BRANCH),
      opened: (await widgets.opened(EXPORT_BRANCH)).map((pull) => ({
        title: pull.title,
        base: pull.baseBranch,
      })),
    }).toEqual({
      pullUrl: "https://github.com/acme/widgets/pull/1",
      branch: new Map([[REVIEWER_FILE.path, REVIEWER_FILE.content]]),
      opened: [
        {
          title: "Move this repository's agent overrides into .lore/agents/",
          base: "main",
        },
      ],
    });
  });

  it("opens one pull request per repository when the export runs twice", async () => {
    const { deps, github } = fakeFloorAndGitHub([
      "acme/widgets",
      "acme/gadgets",
    ]);

    await exportAgentOverrides(deps, { dryRun: false });
    const second = await exportAgentOverrides(deps, { dryRun: false });

    expect({
      second: second.repos.map((entry) => [entry.repo, entry.skipped]),
      opened: await Promise.all(
        [...github.values()].map(
          async (repo) => (await repo.opened(EXPORT_BRANCH)).length,
        ),
      ),
    }).toEqual({
      second: [
        ["acme/gadgets", "already_exported"],
        ["acme/widgets", "already_exported"],
      ],
      opened: [1, 1],
    });
  });

  it("opens no pull request when one from the branch was merged", async () => {
    const { deps, github } = fakeFloorAndGitHub(["acme/widgets"]);

    await github.get("acme/widgets")!.seedMergedPull(EXPORT_BRANCH);
    const result = await exportAgentOverrides(deps, { dryRun: false });

    expect(result.repos.map((entry) => entry.skipped)).toEqual([
      "already_exported",
    ]);
  });

  it("opens no pull request when the default branch already holds the same file", async () => {
    const { deps, github } = fakeFloorAndGitHub(["acme/widgets"]);

    github
      .get("acme/widgets")!
      .defaultFiles.set(REVIEWER_FILE.path, REVIEWER_FILE.content);
    const result = await exportAgentOverrides(deps, { dryRun: false });

    expect(result.repos.map((entry) => entry.skipped)).toEqual([
      "already_exported",
    ]);
  });

  it("skips acme/legacy as not onboarded and still opens the pull request of acme/widgets", async () => {
    const { deps } = fakeFloorAndGitHub(
      ["acme/legacy", "acme/widgets"],
      ["acme/widgets"],
    );

    const result = await exportAgentOverrides(deps, { dryRun: false });

    expect(
      result.repos.map((entry) => [entry.repo, entry.skipped, entry.pull_url]),
    ).toEqual([
      ["acme/legacy", "not_onboarded", null],
      ["acme/widgets", null, "https://github.com/acme/widgets/pull/1"],
    ]);
  });

  it("reports the error of acme/gadgets and still opens the pull request of acme/widgets", async () => {
    const { deps, github } = fakeFloorAndGitHub([
      "acme/gadgets",
      "acme/widgets",
    ]);

    github.get("acme/gadgets")!.failWith(new Error("GitHub answered 502"));
    const result = await exportAgentOverrides(deps, { dryRun: false });

    expect(
      result.repos.map((entry) => [entry.repo, entry.error, entry.pull_url]),
    ).toEqual([
      ["acme/gadgets", "GitHub answered 502", null],
      ["acme/widgets", null, "https://github.com/acme/widgets/pull/1"],
    ]);
  });

  it("skips a repository whose only variant repeats the organisation default as nothing_to_export", async () => {
    const { deps } = fakeFloorAndGitHub(["acme/widgets"]);

    deps.agents = async () => [
      {
        id: "reviewer",
        body: {
          settings: floorSettingsOf(SHIPPED_REVIEWER),
          variants: {
            "github.com/acme/widgets": { prompt: SHIPPED_REVIEWER.prompt! },
          },
        },
      },
    ];
    const result = await exportAgentOverrides(deps, { dryRun: false });

    expect(result.repos.map((entry) => entry.skipped)).toEqual([
      "nothing_to_export",
    ]);
  });

  it("reports an error and opens nothing for a repository holding a variant no file can write", async () => {
    const { deps, github } = fakeFloorAndGitHub(["acme/widgets"]);

    deps.agents = async () => [
      {
        id: "reviewer",
        body: {
          settings: floorSettingsOf(SHIPPED_REVIEWER),
          variants: {
            "github.com/acme/widgets": {
              prices: {
                m: {
                  inputPerMillion: 1,
                  outputPerMillion: 2,
                  cacheWritePerMillion: 3,
                },
              },
            },
          },
        },
      },
    ];
    const result = await exportAgentOverrides(deps, { dryRun: false });

    expect(result.repos[0].error).toMatch(/^no file can hold reviewer: /);
    expect(await github.get("acme/widgets")!.opened(EXPORT_BRANCH)).toEqual([]);
  });
});
