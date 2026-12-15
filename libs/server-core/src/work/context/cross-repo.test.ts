import { describe, it, expect } from "vitest";
import type { Pool } from "pg";
import { repoContextSettings } from "./cross-repo.js";

const poolWith = (settings: unknown) =>
  ({ query: async () => ({ rows: [{ settings }] }) }) as unknown as Pool;

describe("repoContextSettings", () => {
  it("returns context backend both and leaves settings.utopia kb-1 / src-docs to the knowledge layer", async () => {
    const settings = await repoContextSettings(
      poolWith({
        context_backend: "both",
        utopia: {
          kb_id: "kb-1",
          docs_source_id: "src-docs",
          ontology_version: 3,
        },
      }),
      "re-cinq/lore",
    );

    expect(settings).toEqual({
      crossRepo: false,
      contextBackend: "both",
    });
  });

  it("returns knowledge layer utopia beside context backend lore, and no layer for a knowledge_layer of both", async () => {
    const named = await repoContextSettings(
      poolWith({ knowledge_layer: "utopia", context_backend: "lore" }),
      "re-cinq/lore",
    );
    const both = await repoContextSettings(
      poolWith({ knowledge_layer: "both" }),
      "re-cinq/lore",
    );

    expect({ named, both }).toEqual({
      named: {
        crossRepo: false,
        contextBackend: "lore",
        knowledgeLayer: "utopia",
      },
      both: { crossRepo: false },
    });
  });

  it("returns the linked repos re-cinq/HALEngine and re-cinq/bowman-ui that settings.cross_repo_repos names", async () => {
    const settings = await repoContextSettings(
      poolWith({
        cross_repo: true,
        cross_repo_repos: ["re-cinq/HALEngine", "re-cinq/bowman-ui"],
      }),
      "re-cinq/Otto",
    );

    expect(settings).toEqual({
      crossRepo: true,
      linkedRepos: ["re-cinq/HALEngine", "re-cinq/bowman-ui"],
    });
  });

  it("returns the linked base kb-docs / Team docs from settings.cross_repo_kbs and drops malformed entries", async () => {
    const settings = await repoContextSettings(
      poolWith({
        cross_repo: true,
        cross_repo_kbs: [
          { kb_id: "kb-docs", name: "Team docs" },
          { kb_id: 7 },
          "junk",
          { name: "no id" },
        ],
      }),
      "re-cinq/Otto",
    );

    expect(settings).toEqual({
      crossRepo: true,
      linkedBases: [{ kbId: "kb-docs", name: "Team docs" }],
    });
  });

  it("returns no linkedBases field when settings has no cross_repo_kbs", async () => {
    const settings = await repoContextSettings(
      poolWith({ cross_repo: true }),
      "re-cinq/Otto",
    );

    expect(settings).toEqual({ crossRepo: true });
  });
});
