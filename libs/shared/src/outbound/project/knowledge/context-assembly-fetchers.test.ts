import { describe, it, expect, vi } from "vitest";

vi.mock("../../embeddings/embedding-service.js", () => ({
  getQueryEmbedding: async () => null,
}));

import { fetchers } from "./context-assembly-fetchers.js";

type Call = { sql: string; params: unknown[] };

function scriptedPool(route: (sql: string) => unknown[] = () => []) {
  const calls: Call[] = [];

  return {
    calls,
    query: async <T>(
      sql: string,
      params: unknown[] = [],
    ): Promise<{ rows: T[] }> => {
      calls.push({ sql, params });

      return { rows: route(sql) as T[] };
    },
  };
}

const hit = (id: string, source: string, rank: number) => ({
  id,
  key: id,
  value: `about ${id}`,
  agent_id: "a1",
  source,
  kw_rank: String(rank),
});

describe("fetchers.history", () => {
  it("answers disabled and asks the database nothing, since the Lore database keeps no commits", async () => {
    const pool = scriptedPool();

    expect({
      history: await fetchers.history?.(pool, "q", "re-cinq/lore", {}),
      calls: pool.calls,
    }).toEqual({ history: { sources: [], status: "disabled" }, calls: [] });
  });
});

describe("fetchers.episodes", () => {
  it("asks the fact legs for episodes only, never the memories table, and returns the 2 episode rows", async () => {
    const pool = scriptedPool((sql) =>
      /FROM memory\.facts f/.test(sql)
        ? [hit("e1", "episode", 1), hit("e2", "episode", 2)]
        : [],
    );

    const res = await fetchers.episodes(pool, "deploy", undefined, {
      agentId: "a1",
    });

    expect({
      status: res.status,
      paths: res.sources.map((s) => s.source_path),
      memoriesQueried: pool.calls.some((c) =>
        /FROM memory\.memories m/.test(c.sql),
      ),
      factSources: pool.calls
        .filter((c) => /FROM memory\.facts f/.test(c.sql))
        .map((c) => c.params[3]),
    }).toEqual({
      status: "ok",
      paths: ["e1", "e2"],
      memoriesQueried: false,
      factSources: [["episode"]],
    });
  });
});

describe("fetchers.graph", () => {
  it("queries the graph for 'settings' and 'lore-api' from 'Add the new settings update for lore-api', not for 'update'", async () => {
    const pool = scriptedPool();

    await fetchers.graph(
      pool,
      "Add the new settings update for lore-api",
      "re-cinq/lore",
    );

    expect(pool.calls.map((c) => c.params[0])).toEqual([
      "settings",
      "lore-api",
    ]);
  });

  it("returns cross-organization graph edges and linked cross-repository docs across acme-corp/web and re-cinq/shared-auth without tenant separation", async () => {
    const pool = scriptedPool((sql) => {
      if (sql.includes("SELECT settings FROM lore.repos")) {
        return [{ settings: { cross_repo_repos: ["re-cinq/shared-auth"] } }];
      }

      if (sql.includes("FROM org_shared.chunks")) {
        return [
          {
            content: "Shared OAuth handshake",
            file_path: "docs/auth.md",
            content_type: "doc",
            score: 0.9,
          },
        ];
      }

      if (sql.includes("FROM memory.edges")) {
        return [
          {
            entity: "checkout",
            entity_type: "service",
            relation: "uses",
            related_entity: "shared-auth",
            related_type: "service",
            direction: "outgoing",
            properties: {},
            valid_from: "2026-11-17T00:00:00.000Z",
          },
        ];
      }

      return [];
    });
    const crossRepo = await fetchers.cross_repo(
      pool,
      "oauth handshake",
      "acme-corp/web",
    );
    const graph = await fetchers.graph(pool, "checkout", undefined, {
      readableRepos: ["acme-corp/web", "re-cinq/shared-auth"],
    });

    expect({
      crossStatus: crossRepo.status,
      crossRepos: crossRepo.sources.map(({ repo, source_path }) => ({
        repo,
        source_path,
      })),
      graphStatus: graph.status,
      graphLines: graph.sources.map(({ text }) => text),
    }).toEqual({
      crossStatus: "ok",
      crossRepos: [
        { repo: "re-cinq/shared-auth", source_path: "docs/auth.md" },
      ],
      graphStatus: "ok",
      graphLines: ["checkout (service) --uses--> shared-auth (service)"],
    });
  });
});
