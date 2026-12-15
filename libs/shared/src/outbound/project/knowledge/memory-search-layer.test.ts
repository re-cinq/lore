import { describe, it, expect } from "vitest";
import type {
  KnowledgeHit,
  KnowledgeLayer,
  KnowledgeScope,
} from "./knowledge-port.js";
import { searchLayerMemories } from "./memory-search-layer.js";

const memoryHit = (key: string, text: string, score: number): KnowledgeHit => ({
  kind: "memories",
  key,
  text,
  score,
  seq: 0,
});

interface Store {
  id: string;
  hits: KnowledgeHit[];
}

function layerOver(
  stores: { repo: Store; org: Store },
  searched: KnowledgeScope[] = [],
): KnowledgeLayer {
  return {
    holds: async () => ["memories"],
    search: async (scope) => {
      searched.push(scope);

      const store = "repo" in scope ? stores.repo : stores.org;

      return {
        status: "ok",
        store: store.id,
        hits: store.hits,
        hasMore: false,
      };
    },
    fetch: async () => ({ status: "not_found" }),
    searchBase: async () => ({ status: "not_set_up" }),
  };
}

describe("searchLayerMemories", () => {
  it("answers each hit once for re-cinq/memory, the repo whose store kb-memory is the org's own, though the two searches scored it apart", async () => {
    const found = await searchLayerMemories(
      layerOver({
        repo: {
          id: "kb-memory",
          hits: [
            memoryHit(
              "memory:claude-bogdan/deploy",
              "roll back with helm",
              0.9,
            ),
            memoryHit("memory:claude-anna/ci", "ci runs on main", 0.5),
          ],
        },
        org: {
          id: "kb-memory",
          hits: [
            memoryHit(
              "memory:claude-bogdan/deploy",
              "roll back with helm",
              0.89,
            ),
            memoryHit("memory:claude-anna/ci", "ci runs on main", 0.51),
          ],
        },
      }),
      { query: "deploy", repo: "re-cinq/memory", limit: 10 },
    );

    expect(found?.map((hit) => hit.key)).toEqual(["deploy", "ci"]);
  });

  it("keeps a memory of the repo's store and one of the org's store under the same agent and key, both", async () => {
    const found = await searchLayerMemories(
      layerOver({
        repo: {
          id: "kb-lore",
          hits: [
            memoryHit("memory:claude-bogdan/deploy", "repo: use argo", 0.9),
          ],
        },
        org: {
          id: "kb-memory",
          hits: [
            memoryHit("memory:claude-bogdan/deploy", "org: use helm", 0.7),
          ],
        },
      }),
      { query: "deploy", repo: "re-cinq/lore", limit: 10 },
    );

    expect(found?.map((hit) => hit.value)).toEqual([
      "repo: use argo",
      "org: use helm",
    ]);
  });

  it("searches only the org's store when the search names no repo", async () => {
    const searched: KnowledgeScope[] = [];

    await searchLayerMemories(
      layerOver(
        {
          repo: { id: "kb-lore", hits: [] },
          org: { id: "kb-memory", hits: [] },
        },
        searched,
      ),
      {
        query: "deploy",
        limit: 10,
      },
    );

    expect(searched).toEqual([{ org: true }]);
  });
});
