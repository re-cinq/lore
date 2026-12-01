import { describe, it, expect, vi } from "vitest";

vi.mock("../../embeddings/embedding-service.js", () => ({
  getQueryEmbedding: async () => null,
}));

import {
  episodeDocument,
  memoryDocument,
} from "../../../domain/utopia/memory/memory-documents.js";
import { fetchers } from "./context-assembly-fetchers.js";
import { memorySectionReader } from "./context-assembly-utopia-memory.js";
import { utopiaMemoryHits } from "./memory-search-utopia.js";

type Call = { sql: string; params: unknown[] };

describe("fetchers.facts", () => {
  it("queries fact legs for fact sources only, excludes episode-derived rows, resolves recent conflicts, and formats fact items", async () => {
    const storedRows = [
      factRow("f1", 1, "high", null),
      factRow("f2", 2, "medium", null),
      factRow("ef1", 3, "high", "ep-1"),
    ];
    const pool = scriptedPool((sql, params) => {
      if (/FROM memory\.facts f/.test(sql)) {
        const sources = params[3] as string[] | null;

        return storedRows
          .map(({ episode_id, ...row }) => ({
            ...row,
            source: episode_id ? "episode" : "fact",
          }))
          .filter((row) => !sources || sources.includes(row.source));
      }

      if (/FROM memory\.fact_conflicts/.test(sql)) {
        return [{ new_fact_id: "f2" }];
      }

      return [];
    });

    const res = await fetchers.facts?.(pool, "deploy", undefined, {
      agentId: "a1",
    });

    expect({
      status: res?.status,
      items: res?.sources.map((s) => ({
        source_path: s.source_path,
        content_type: s.content_type,
        text: s.text,
      })),
      memoriesQueried: pool.calls.some((c) =>
        /FROM memory\.memories m/.test(c.sql),
      ),
      factSources: pool.calls
        .filter((c) => /FROM memory\.facts f/.test(c.sql))
        .map((c) => c.params[3]),
      conflictIds: pool.calls
        .filter((c) => /FROM memory\.fact_conflicts/.test(c.sql))
        .map((c) => c.params[0]),
    }).toEqual({
      status: "ok",
      items: [
        {
          source_path: "f1",
          content_type: "fact",
          text: "**f1** (fact) [high]: about f1",
        },
        {
          source_path: "f2",
          content_type: "fact",
          text: "**f2** (fact) [medium] [CONFLICT]: about f2",
        },
      ],
      memoriesQueried: false,
      factSources: [["fact"]],
      conflictIds: [["f1", "f2"]],
    });
  });
});

describe("memorySectionReader for facts", () => {
  it("answers facts from Utopia memory search with formatted fact items", async () => {
    const readSection = memorySectionReader(
      async () => [
        {
          key: "deployNote",
          value: "deploy with deployFact",
          score: 1,
          agent_id: "a1",
          source: "memory",
        },
        {
          key: "deployFactNote",
          value: "deployFact requires token",
          score: 0.8,
          agent_id: "a1",
          source: "fact",
          confidence: "high",
        },
      ],
      "deploy with deployFact",
      ["deployFact"],
    );

    const res = await readSection("facts");

    expect({
      status: res?.status,
      items: res?.sources.map((s) => ({
        source_path: s.source_path,
        content_type: s.content_type,
        text: s.text,
      })),
    }).toEqual({
      status: "ok",
      items: [
        {
          source_path: "deployFactNote",
          content_type: "fact",
          text: "**deployFactNote** (fact) [high]: deployFact requires token",
        },
      ],
    });
  });

  it("answers empty for facts when utopiaMemoryHits returns only mirrored memory and episode documents", async () => {
    const memDoc = memoryDocument({
      agentId: "a1",
      key: "deployNote",
      value: "deploy with deployFact",
      createdAt: "2026-11-01T00:00:00Z",
      live: true,
    });
    const epDoc = episodeDocument({
      id: "e1",
      content: "deployFact observed during episode",
      createdAt: "2026-11-01T00:00:00Z",
    });
    const hits = utopiaMemoryHits(
      [
        {
          chunkId: "c1",
          documentId: "d1",
          seq: 0,
          text: memDoc.content ?? "",
          filename: memDoc.filename,
          sourceId: "src-mem",
          externalId: memDoc.external_id,
          score: 0.9,
          bm25Rank: 1,
          vectorRank: 1,
        },
        {
          chunkId: "c2",
          documentId: "d2",
          seq: 0,
          text: epDoc.content ?? "",
          filename: epDoc.filename,
          sourceId: "src-ep",
          externalId: epDoc.external_id,
          score: 0.8,
          bm25Rank: 2,
          vectorRank: 2,
        },
      ],
      { memories: "src-mem", episodes: "src-ep" },
      { limit: 30 },
    );
    const readSection = memorySectionReader(
      async () => hits,
      "deploy with deployFact",
      ["deployFact"],
    );

    const [factsRes, episodesRes] = await Promise.all([
      readSection("facts"),
      readSection("episodes"),
    ]);

    expect({
      facts: factsRes,
      episodeKeys: episodesRes?.sources.map((s) => s.source_path),
    }).toEqual({
      facts: { sources: [], status: "empty" },
      episodeKeys: ["episode-e1"],
    });
  });
});

describe("fetchers.facts refusals", () => {
  it("keeps a fact of acme/other out when the reader may read only acme/a", async () => {
    const rows = [
      { ...factHit("mine", 1, "high"), repo: "acme/a" },
      { ...factHit("theirs", 2, "high"), repo: "acme/other" },
    ];
    const pool = scriptedPool((sql, params) => {
      if (!/FROM memory\.facts f/.test(sql)) {
        return [];
      }
      const readable = params[4] as string[] | null;

      return rows.filter((r) => !readable || readable.includes(r.repo));
    });

    const res = await fetchers.facts?.(pool, "deploy", "acme/a", {
      agentId: "a1",
      readableRepos: ["Acme/A"],
    });

    expect({
      keys: res?.sources.map((s) => s.source_path),
      bound: pool.calls
        .filter((c) => /FROM memory\.facts f/.test(c.sql))
        .map((c) => c.params[4]),
    }).toEqual({ keys: ["mine"], bound: [["acme/a"]] });
  });

  it("writes no retrieval UPDATE and no audit row for a passive read of fact f1", async () => {
    const pool = scriptedPool((sql) =>
      /FROM memory\.facts f/.test(sql) ? [factHit("f1", 1, "high")] : [],
    );

    const res = await fetchers.facts?.(pool, "deploy", undefined, {
      agentId: "a1",
      passive: true,
    });

    expect({
      status: res?.status,
      writes: pool.calls.filter((c) => /^\s*(UPDATE|INSERT)/.test(c.sql)),
    }).toEqual({ status: "ok", writes: [] });
  });

  it("answers status error with no facts when the fact search fails", async () => {
    const pool = {
      query: async () => {
        throw new Error("connection reset");
      },
    };

    const res = await fetchers.facts?.(pool, "deploy", undefined, {
      agentId: "a1",
    });

    expect(res).toEqual({ sources: [], status: "error" });
  });
});

function scriptedPool(route: (sql: string, params: unknown[]) => unknown[]) {
  const calls: Call[] = [];

  return {
    calls,
    query: async <T>(
      sql: string,
      params: unknown[] = [],
    ): Promise<{ rows: T[] }> => {
      calls.push({ sql, params });

      return { rows: route(sql, params) as T[] };
    },
  };
}

function factRow(
  id: string,
  rank: number,
  confidence: string,
  episodeId: string | null,
) {
  return {
    id,
    key: id,
    value: `about ${id}`,
    agent_id: "a1",
    episode_id: episodeId,
    confidence,
    kw_rank: String(rank),
  };
}

function factHit(id: string, rank: number, confidence: string) {
  return {
    id,
    key: id,
    value: `about ${id}`,
    agent_id: "a1",
    source: "fact",
    confidence,
    kw_rank: String(rank),
  };
}
