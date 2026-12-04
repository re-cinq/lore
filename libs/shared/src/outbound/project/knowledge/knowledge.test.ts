import { describe, it, expect } from "vitest";
import { KnowledgeView } from "./knowledge.js";
import type { KnowledgePort } from "./knowledge-port.js";
import { InMemoryKnowledge } from "./knowledge-memory.js";

function fakeKnowledge(): KnowledgePort {
  return {
    assembleContext: async (repo, query) => ({ text: `[${repo}] ${query}` }),
    queryLiveGraph: async (repo) => [
      {
        entity: repo,
        entity_type: "service",
        relation: "uses",
        related_entity: "pgvector",
        related_type: "technology",
        direction: "outgoing",
        properties: {},
        valid_from: "t",
      },
    ],
    queryTrace: async () => "trace not yet available",
    listSpecs: async (repo) =>
      repo === "re-cinq/lore" ? [{ path: "specs/x/spec.md", title: "X" }] : [],
    listAdrs: async () => [],
    sessionActivity: async () => ({ developers: 0, lastAt: null }),
  };
}

describe("KnowledgeView", () => {
  it("assembles context scoped to the repo", async () => {
    const facade = new KnowledgeView("re-cinq/lore", fakeKnowledge());

    expect(await facade.assembleContext("how does auth work")).toEqual({
      text: "[re-cinq/lore] how does auth work",
    });
  });

  it("lists the repo's specs", async () => {
    const facade = new KnowledgeView("re-cinq/lore", fakeKnowledge());

    expect(await facade.listSpecs()).toEqual([
      { path: "specs/x/spec.md", title: "X" },
    ]);
  });

  it("reads 1 developer's sessions on re-cinq/lore, leaving other/repo's out", async () => {
    const facade = new KnowledgeView(
      "re-cinq/lore",
      new InMemoryKnowledge({
        sessions: [
          {
            repo: "re-cinq/lore",
            agentId: "dev-1",
            createdAt: "2026-12-01T10:00:00.000Z",
          },
          {
            repo: "other/repo",
            agentId: "dev-2",
            createdAt: "2026-12-03T10:00:00.000Z",
          },
        ],
      }),
    );

    expect(await facade.sessionActivity()).toEqual({
      developers: 1,
      lastAt: "2026-12-01T10:00:00.000Z",
    });
  });
});
