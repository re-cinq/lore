import { describe, it, expect } from "vitest";
import { KnowledgeView } from "./knowledge.js";
import {
  NO_KNOWLEDGE_LAYER,
  type KnowledgePort,
  type KnowledgeScope,
} from "./knowledge-port.js";
import { InMemoryKnowledge } from "./knowledge-memory.js";
import { PgKnowledge } from "./knowledge-pg.js";

function fakeKnowledge(searched: KnowledgeScope[] = []): KnowledgePort {
  return {
    ...NO_KNOWLEDGE_LAYER,
    search: async (scope) => {
      searched.push(scope);

      return { status: "ok", store: "kb-1", hits: [], hasMore: false };
    },
    fetch: async (scope, _kind, key) =>
      "repo" in scope && key === "issue:7"
        ? { status: "found", content: `${scope.repo} #7` }
        : { status: "not_found" },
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

  it("searches the store of re-cinq/lore, the repo it is bound to", async () => {
    const searched: KnowledgeScope[] = [];
    const facade = new KnowledgeView("re-cinq/lore", fakeKnowledge(searched));

    await facade.search("deploy", {
      kinds: ["docs"],
      window: { topK: 10, offset: 0 },
    });

    expect(searched).toEqual([{ repo: "re-cinq/lore" }]);
  });

  it("fetches issue:7 from the repo's store", async () => {
    const facade = new KnowledgeView("re-cinq/lore", fakeKnowledge());

    expect(await facade.fetch("issues", "issue:7")).toEqual({
      status: "found",
      content: "re-cinq/lore #7",
    });
  });
});

describe("the knowledge adapters' layer", () => {
  const issueLayer = {
    ...NO_KNOWLEDGE_LAYER,
    fetch: async () => ({ status: "found" as const, content: "#7" }),
  };

  it("hands a fetch of issue:7 to the layer the Pg and in-memory adapters are given", async () => {
    const adapters = [
      new PgKnowledge({} as never, issueLayer),
      new InMemoryKnowledge({ layer: issueLayer }),
    ];

    expect(
      await Promise.all(
        adapters.map((adapter) =>
          adapter.fetch({ repo: "re-cinq/lore" }, "issues", "issue:7"),
        ),
      ),
    ).toEqual([
      { status: "found", content: "#7" },
      { status: "found", content: "#7" },
    ]);
  });

  it("holds nothing and answers not_set_up without a layer", async () => {
    const adapter = new PgKnowledge({} as never);

    expect({
      holds: await adapter.holds({ repo: "re-cinq/lore" }),
      search: await adapter.search({ org: true }, "deploy", {
        kinds: ["memories"],
        window: { topK: 10, offset: 0 },
      }),
    }).toEqual({ holds: [], search: { status: "not_set_up" } });
  });
});
