import { describe, expect, it } from "vitest";
import type { PackSyncState } from "@re-cinq/lore-shared";
import type { RepoPackSync } from "@re-cinq/lore-shared/models/repo-pack-sync.js";
import type {
  AgentLayers,
  Variant,
} from "@re-cinq/lore-shared/project/agents/agent-defs-floor.js";
import { InMemoryRepoPackSyncs } from "@re-cinq/lore-shared/project/repo-pack-syncs/repo-pack-syncs-memory.js";
import { readRepoPack, type RepoPackReadDeps } from "./read-repo-pack.js";

const REPO = "acme/widgets";
const REVIEWER_FILE = ".lore/agents/reviewer.md";
const SHIPPED_REVIEWER: Variant = { model: "sonnet", prompt: "Review." };
const SHIPPED_TRIAGER: Variant = { model: "haiku", prompt: "Triage." };
const SHIPPED = new Map<string, Variant>([
  ["reviewer", SHIPPED_REVIEWER],
  ["triager", SHIPPED_TRIAGER],
]);
const LORE = { layer: "lore", file: null } as const;

const SYNCED: RepoPackSync = {
  repo: REPO,
  commit: "9a7b72d",
  belowVersion: "v1.2.0+4f1c2aa",
  appliedAt: new Date("2026-12-08T09:30:00.000Z"),
  agents: [{ name: "reviewer", source: "override", path: REVIEWER_FILE }],
  skills: ["acme-review"],
  lines: [],
  refusedFiles: [],
  error: null,
  errorAt: null,
};

const PACK_SYNC: PackSyncState = {
  repo: "acme/lore-pack",
  ref: "main",
  commit: "4f1c2aa",
  applied_at: "2026-12-07T08:00:00.000Z",
  agent_count: 1,
  line_count: 0,
  extra_count: 1,
  refused_files: [],
  agents: ["reviewer"],
  agent_files: [
    { name: "reviewer", path: "code-review/agents/reviewer.extra.md" },
  ],
  pipelines: [],
  skill_count: 0,
  skills: [],
  error: null,
  error_at: null,
};

function shippedLayers(...names: string[]): AgentLayers[] {
  return names.map((name) => ({
    name,
    settings: SHIPPED.get(name) ?? {},
    variant: null,
  }));
}

async function readWith(
  overrides: Partial<RepoPackReadDeps> & { row?: RepoPackSync } = {},
) {
  const { row, ...deps } = overrides;
  const syncs = new InMemoryRepoPackSyncs();

  if (row) {
    await syncs.write(row);
  }

  return readRepoPack(
    {
      syncs,
      layers: async () => shippedLayers("reviewer"),
      shipped: () => SHIPPED,
      packSync: async () => null,
      baseImage: async () => null,
      host: "github.com",
      ...deps,
    },
    REPO,
  );
}

describe("readRepoPack", () => {
  it("answers no sync and every value from lore for a repository that never synced", async () => {
    expect(await readWith()).toEqual({
      sync: null,
      agents: [{ name: "reviewer", sources: { model: LORE, prompt: LORE } }],
    });
  });

  it("names the repository file for the model its .lore/agents/reviewer.md set, and keeps triager from lore", async () => {
    const view = await readWith({
      row: SYNCED,
      layers: async () => [
        {
          name: "reviewer",
          settings: SHIPPED_REVIEWER,
          variant: { model: "opus" },
        },
        ...shippedLayers("triager"),
      ],
    });

    expect(view).toEqual({
      sync: {
        commit: "9a7b72d",
        commit_url: "https://github.com/acme/widgets/commit/9a7b72d",
        applied_at: "2026-12-08T09:30:00.000Z",
        agents: [{ name: "reviewer", source: "override", path: REVIEWER_FILE }],
        skills: ["acme-review"],
        lines: [],
        refused_files: [],
        error: null,
        error_at: null,
      },
      agents: [
        {
          name: "reviewer",
          sources: {
            model: {
              layer: "repository",
              file: {
                repo: REPO,
                path: REVIEWER_FILE,
                commit: "9a7b72d",
                url: "https://github.com/acme/widgets/blob/9a7b72d/.lore/agents/reviewer.md",
              },
            },
            prompt: LORE,
          },
        },
        { name: "triager", sources: { model: LORE, prompt: LORE } },
      ],
    });
  });

  it("lists a refused file with its reason and its url at the synced commit", async () => {
    const view = await readWith({
      row: {
        ...SYNCED,
        refusedFiles: [{ path: REVIEWER_FILE, reason: "unknown key modle" }],
      },
    });

    expect(view.sync?.refused_files).toEqual([
      {
        path: REVIEWER_FILE,
        reason: "unknown key modle",
        url: "https://github.com/acme/widgets/blob/9a7b72d/.lore/agents/reviewer.md",
      },
    ]);
  });

  it("answers no commit url, no refused url and the error when the first sync failed", async () => {
    const view = await readWith({
      row: {
        ...SYNCED,
        commit: null,
        appliedAt: null,
        agents: [],
        skills: [],
        refusedFiles: [{ path: REVIEWER_FILE, reason: "unknown key modle" }],
        error: "GET /repos/acme/widgets/commits/main answered 404",
        errorAt: new Date("2026-12-08T09:45:00.000Z"),
      },
    });

    expect(view.sync).toEqual({
      commit: null,
      commit_url: null,
      applied_at: null,
      agents: [],
      skills: [],
      lines: [],
      refused_files: [
        { path: REVIEWER_FILE, reason: "unknown key modle", url: null },
      ],
      error: "GET /repos/acme/widgets/commits/main answered 404",
      error_at: "2026-12-08T09:45:00.000Z",
    });
  });

  it("answers repository with no file for a variant saved in the web UI", async () => {
    const view = await readWith({
      row: { ...SYNCED, agents: [] },
      layers: async () => [
        {
          name: "reviewer",
          settings: SHIPPED_REVIEWER,
          variant: { model: "opus" },
        },
      ],
    });

    expect(view.agents).toEqual([
      {
        name: "reviewer",
        sources: {
          model: { layer: "repository", file: null },
          prompt: LORE,
        },
      },
    ]);
  });

  it("names the pack file for a prompt the organisation pack changed", async () => {
    const view = await readWith({
      packSync: async () => PACK_SYNC,
      layers: async () => [
        {
          name: "reviewer",
          settings: {
            ...SHIPPED_REVIEWER,
            prompt: "Review.\n\nCheck our naming rules.",
          },
          variant: null,
        },
      ],
    });

    expect(view.agents).toEqual([
      {
        name: "reviewer",
        sources: {
          model: LORE,
          prompt: {
            layer: "organisation-pack",
            file: {
              repo: "acme/lore-pack",
              path: "code-review/agents/reviewer.extra.md",
              commit: "4f1c2aa",
              url: "https://github.com/acme/lore-pack/blob/4f1c2aa/code-review/agents/reviewer.extra.md",
            },
          },
        },
      },
    ]);
  });

  it("answers organisation with no file for a changed prompt when no pack is configured", async () => {
    const view = await readWith({
      packSync: async () => null,
      layers: async () => [
        {
          name: "reviewer",
          settings: { ...SHIPPED_REVIEWER, prompt: "Review strictly." },
          variant: null,
        },
      ],
    });

    expect(view.agents).toEqual([
      {
        name: "reviewer",
        sources: {
          model: LORE,
          prompt: { layer: "organisation", file: null },
        },
      },
    ]);
  });

  it("answers repository with no file for the image when the repository sets a base image", async () => {
    const view = await readWith({
      baseImage: async () => "ghcr.io/acme/agent:3",
    });

    expect(view.agents).toEqual([
      {
        name: "reviewer",
        sources: {
          model: LORE,
          prompt: LORE,
          image: { layer: "repository", file: null },
        },
      },
    ]);
  });

  it("builds every url on ghe.acme.test when that is the GitHub host", async () => {
    const view = await readWith({
      host: "ghe.acme.test",
      row: {
        ...SYNCED,
        refusedFiles: [{ path: REVIEWER_FILE, reason: "unknown key modle" }],
      },
      layers: async () => [
        {
          name: "reviewer",
          settings: SHIPPED_REVIEWER,
          variant: { model: "opus" },
        },
      ],
    });

    expect(view).toMatchObject({
      sync: {
        commit_url: "https://ghe.acme.test/acme/widgets/commit/9a7b72d",
        refused_files: [
          {
            url: "https://ghe.acme.test/acme/widgets/blob/9a7b72d/.lore/agents/reviewer.md",
          },
        ],
      },
      agents: [
        {
          sources: {
            model: {
              file: {
                url: "https://ghe.acme.test/acme/widgets/blob/9a7b72d/.lore/agents/reviewer.md",
              },
            },
          },
        },
      ],
    });
  });

  it("answers no sync for acme/widgets when only acme/gadgets has a row", async () => {
    const view = await readWith({ row: { ...SYNCED, repo: "acme/gadgets" } });

    expect(view.sync).toBeNull();
  });
});
