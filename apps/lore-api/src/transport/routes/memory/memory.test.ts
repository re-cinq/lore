import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

vi.mock("@re-cinq/lore-server-core/platform/db.js", () => ({
  getHealthStatus: vi.fn(),
  isDbAvailable: vi.fn(),
  getQueryEmbedding: vi.fn(),
}));
vi.mock("@re-cinq/lore-server-core/features/memory/memory.js", () => ({
  isMemoryDbAvailable: vi.fn(),
  writeMemory: vi.fn(),
  readMemory: vi.fn(),
  deleteMemory: vi.fn(),
  listMemories: vi.fn(),
}));
vi.mock("@re-cinq/lore-server-core/features/memory/memory-file.js", () => ({
  writeMemoryFile: vi.fn(),
  readMemoryFile: vi.fn(),
  deleteMemoryFile: vi.fn(),
  listMemoriesFile: vi.fn(),
  searchMemoryFile: vi.fn(),
}));
vi.mock("@re-cinq/lore-shared/project/knowledge/memory-search.js", () => ({
  searchMemories: vi.fn(),
}));
vi.mock("../../../work/memory/fact-extraction.js", () => ({
  extractFactsForMemory: vi.fn(),
}));
vi.mock("../../../work/utopia/memory/utopia-memory-push.js", () => ({
  mirrorMemory: vi.fn(),
}));
vi.mock(
  "@re-cinq/lore-shared/project/knowledge/memory-search-layer.js",
  () => ({
    searchLayerMemories: vi.fn(),
  }),
);
vi.mock("@re-cinq/lore-server-core/features/context/cross-repo.js", () => ({
  repoContextSettings: vi.fn(async () => ({ crossRepo: false })),
}));

import { getQueryEmbedding } from "@re-cinq/lore-server-core/platform/db.js";
import { repoContextSettings } from "@re-cinq/lore-server-core/features/context/cross-repo.js";
import { searchLayerMemories } from "@re-cinq/lore-shared/project/knowledge/memory-search-layer.js";
import {
  isMemoryDbAvailable,
  writeMemory,
  readMemory,
  deleteMemory,
  listMemories,
} from "@re-cinq/lore-server-core/features/memory/memory.js";
import {
  writeMemoryFile,
  readMemoryFile,
  deleteMemoryFile,
  listMemoriesFile,
  searchMemoryFile,
} from "@re-cinq/lore-server-core/features/memory/memory-file.js";
import { searchMemories } from "@re-cinq/lore-shared/project/knowledge/memory-search.js";
import { extractFactsForMemory } from "../../../work/memory/fact-extraction.js";
import { mirrorMemory } from "../../../work/utopia/memory/utopia-memory-push.js";

const originalEnv = { ...process.env };

function inject(
  payload: string,
  headers: Record<string, string> = AUTH,
  pool: unknown = makePool(),
) {
  return buildServer(() => pool as any).inject({
    method: "POST",
    url: "/api/memory",
    headers,
    payload,
  });
}
const post = (body: unknown, pool: unknown = makePool()) =>
  inject(JSON.stringify(body), AUTH, pool);

describe("POST /api/memory", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    vi.mocked(getQueryEmbedding).mockResolvedValue([0.1, 0.2] as any);
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("writes via DB when memory DB available", async () => {
    memoryDbUp();
    vi.mocked(writeMemory).mockResolvedValue({ id: 1 } as any);
    const res = await post({ action: "write", key: "k", value: "v" });

    expect(res.result).toEqual({ id: 1 });
    expect(getQueryEmbedding).toHaveBeenCalledWith("v");
  });

  it("extracts facts after a DB write when extract_facts is set", async () => {
    memoryDbUp();
    vi.mocked(writeMemory).mockResolvedValue({ key: "k", version: 1 } as never);
    vi.mocked(extractFactsForMemory).mockResolvedValue(undefined);
    await post({
      action: "write",
      key: "k",
      value: "v",
      agent_id: "agent-7",
      repo: "o/r",
      extract_facts: true,
    });

    expect(vi.mocked(extractFactsForMemory).mock.calls[0][1]).toEqual({
      key: "k",
      value: "v",
      agentId: "agent-7",
      repo: "o/r",
    });
  });

  it("skips fact extraction when extract_facts is absent", async () => {
    memoryDbUp();
    vi.mocked(writeMemory).mockResolvedValue({ key: "k", version: 1 } as never);
    await post({ action: "write", key: "k", value: "v" });

    expect(extractFactsForMemory).not.toHaveBeenCalled();
  });

  it("writes via file fallback when memory DB unavailable", async () => {
    memoryDbDown();
    vi.mocked(writeMemoryFile).mockReturnValue({ id: "f" } as any);
    const res = await post({ action: "write", key: "k", value: "v" });

    expect(res.result).toEqual({ id: "f" });
  });

  it("parses a JSON body sent with a non-JSON Content-Type", async () => {
    memoryDbUp();
    vi.mocked(writeMemory).mockResolvedValue({ id: 7 } as any);
    const res = await inject(
      JSON.stringify({ action: "write", key: "k", value: "v" }),
      { ...AUTH, "content-type": "application/x-www-form-urlencoded" },
    );

    expect(res.result).toEqual({ id: 7 });
  });

  it("returns 400 when write is missing value", async () => {
    const res = await post({ action: "write", key: "k" });

    expect(res.statusCode).toBe(400);
  });

  it("reads via DB", async () => {
    memoryDbUp();
    vi.mocked(readMemory).mockResolvedValue({ value: "v" } as any);
    const res = await post({ action: "read", key: "k", version: "3" });

    expect(res.result).toEqual({ value: "v" });
    expect(readMemory).toHaveBeenCalledWith("k", undefined, 3);
  });

  it("reads full history via DB with version=all", async () => {
    memoryDbUp();
    vi.mocked(readMemory).mockResolvedValue([{ v: 1 }] as any);
    await post({ action: "read", key: "k", version: "all" });
    expect(readMemory).toHaveBeenCalledWith("k", undefined, "all");
  });

  it("reads latest via DB when no version given", async () => {
    memoryDbUp();
    vi.mocked(readMemory).mockResolvedValue({ v: 1 } as any);
    await post({ action: "read", key: "k" });
    expect(readMemory).toHaveBeenCalledWith("k", undefined, undefined);
  });

  it("reads a numeric version via file fallback", async () => {
    memoryDbDown();
    vi.mocked(readMemoryFile).mockReturnValue({ v: 2 } as any);
    await post({ action: "read", key: "k", version: "2" });
    expect(readMemoryFile).toHaveBeenCalledWith("k", undefined, 2);
  });

  it("reads full history via file with version=all", async () => {
    memoryDbDown();
    vi.mocked(readMemoryFile).mockReturnValue([{ v: 1 }] as any);
    await post({ action: "read", key: "k", version: "all" });
    expect(readMemoryFile).toHaveBeenCalledWith("k", undefined, "all");
  });

  it("reads latest via file fallback when no version given", async () => {
    memoryDbDown();
    vi.mocked(readMemoryFile).mockReturnValue({ v: 1 } as any);
    await post({ action: "read", key: "k" });
    expect(readMemoryFile).toHaveBeenCalledWith("k", undefined, undefined);
  });

  it("writes with undefined embedding when the embedder returns falsy", async () => {
    memoryDbUp();
    vi.mocked(getQueryEmbedding).mockResolvedValue(null as any);
    vi.mocked(writeMemory).mockResolvedValue({ id: 1 } as any);
    await post({ action: "write", key: "k", value: "v" });
    expect(writeMemory).toHaveBeenCalledWith({
      key: "k",
      value: "v",
      agentId: undefined,
      ttl: undefined,
      embedding: undefined,
      repo: undefined,
    });
  });

  it("returns 400 when read is missing key", async () => {
    const res = await post({ action: "read" });

    expect(res.statusCode).toBe(400);
  });

  it("searches via DB", async () => {
    memoryDbUp();
    vi.mocked(searchMemories).mockResolvedValue([{ m: 1 }] as any);
    const res = await post({ action: "search", query: "q", backend: "lore" });

    expect(res.result).toEqual([{ m: 1 }]);
    expect(getQueryEmbedding).toHaveBeenCalledWith("q");
  });

  it("forwards include_invalidated and graph_augment to the searcher", async () => {
    memoryDbUp();
    vi.mocked(searchMemories).mockResolvedValue([] as never);
    await post({
      action: "search",
      query: "q",
      limit: 5,
      include_invalidated: true,
      graph_augment: true,
      backend: "lore",
    });

    expect(vi.mocked(searchMemories).mock.calls[0].slice(1)).toEqual([
      "q",
      {
        agentId: undefined,
        poolName: undefined,
        limit: 5,
        includeInvalidated: true,
        graphAugment: true,
      },
    ]);
  });

  it("defaults include_invalidated and graph_augment to false", async () => {
    memoryDbUp();
    vi.mocked(searchMemories).mockResolvedValue([] as never);
    await post({ action: "search", query: "q", backend: "lore" });

    expect(vi.mocked(searchMemories).mock.calls[0][2]).toMatchObject({
      includeInvalidated: false,
      graphAugment: false,
    });
  });

  it("searches via file fallback", async () => {
    memoryDbDown();
    vi.mocked(searchMemoryFile).mockReturnValue([] as any);
    await post({ action: "search", query: "q", backend: "lore" });
    expect(searchMemoryFile).toHaveBeenCalledWith("q", undefined, 10);
  });

  it("returns 400 when search is missing query", async () => {
    const res = await post({ action: "search" });

    expect(res.statusCode).toBe(400);
  });

  it("deletes via DB", async () => {
    memoryDbUp();
    vi.mocked(deleteMemory).mockResolvedValue({ ok: true } as any);
    const res = await post({ action: "delete", key: "k" });

    expect(res.result).toEqual({ ok: true });
  });

  it("mirrors key k of agent-7 in o/r to Utopia after a DB write", async () => {
    memoryDbUp();
    vi.mocked(writeMemory).mockResolvedValue({ key: "k", version: 1 } as never);
    const pool = makePool();

    await post(
      {
        action: "write",
        key: "k",
        value: "v",
        agent_id: "agent-7",
        repo: "o/r",
      },
      pool,
    );

    expect(vi.mocked(mirrorMemory).mock.calls).toEqual([
      [pool, { key: "k", agentId: "agent-7", repo: "o/r" }],
    ]);
  });

  it("mirrors key k of agent-7 to Utopia after a DB delete, so its rows are tombstoned", async () => {
    memoryDbUp();
    vi.mocked(deleteMemory).mockResolvedValue({ key: "k", deleted: true });
    const pool = makePool();

    await post({ action: "delete", key: "k", agent_id: "agent-7" }, pool);

    expect(vi.mocked(mirrorMemory).mock.calls).toEqual([
      [pool, { key: "k", agentId: "agent-7" }],
    ]);
  });

  it("mirrors nothing to Utopia when the write falls back to a file", async () => {
    memoryDbDown();
    vi.mocked(writeMemoryFile).mockReturnValue({ key: "k" } as never);
    await post({ action: "write", key: "k", value: "v" });

    expect(mirrorMemory).not.toHaveBeenCalled();
  });

  it("deletes via file fallback", async () => {
    memoryDbDown();
    vi.mocked(deleteMemoryFile).mockReturnValue({ ok: 1 } as any);
    await post({ action: "delete", key: "k" });
    expect(deleteMemoryFile).toHaveBeenCalled();
  });

  it("returns 400 when delete is missing key", async () => {
    const res = await post({ action: "delete" });

    expect(res.statusCode).toBe(400);
  });

  it("lists via DB with default limit 50 offset 0", async () => {
    memoryDbUp();
    vi.mocked(listMemories).mockResolvedValue({
      memories: [{ k: 1 }],
      total: 1,
    } as any);
    await post({ action: "list" });
    expect(listMemories).toHaveBeenCalledWith(undefined, 50, 0, undefined);
  });

  it("threads offset through and echoes paging metadata", async () => {
    memoryDbUp();
    vi.mocked(listMemories).mockResolvedValue({
      memories: [{ k: 2 }],
      total: 9,
    } as any);
    const res = await post({ action: "list", limit: 5, offset: 5 });

    expect(listMemories).toHaveBeenCalledWith(undefined, 5, 5, undefined);
    expect(res.result).toEqual({
      memories: [{ k: 2 }],
      total: 9,
      limit: 5,
      offset: 5,
    });
  });

  it("caps the list limit at 100", async () => {
    memoryDbUp();
    vi.mocked(listMemories).mockResolvedValue({
      memories: [],
      total: 0,
    } as any);
    await post({ action: "list", limit: 999 });
    expect(listMemories).toHaveBeenCalledWith(undefined, 100, 0, undefined);
  });

  it("lists via file fallback", async () => {
    memoryDbDown();
    vi.mocked(listMemoriesFile).mockReturnValue({
      memories: [],
      total: 0,
    } as any);
    await post({ action: "list", offset: 3 });
    expect(listMemoriesFile).toHaveBeenCalledWith(undefined, 50, 3);
  });

  it("returns 400 for an unknown action", async () => {
    const res = await post({ action: "frobnicate" });

    expect(res.statusCode).toBe(400);
  });

  it("returns 400 on invalid JSON, not 500", async () => {
    const res = await inject("{bad");

    expect(res.statusCode).toBe(400);
  });

  it("returns 401 when the bearer token is absent", async () => {
    const res = await inject(JSON.stringify({ action: "list" }), {});

    expect(res.statusCode).toBe(401);
    expect(JSON.parse(res.payload)).toEqual({ error: "unauthorized" });
  });

  it("returns 403 when the token lacks write scope", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [{ scopes: ["read"] }] });
    const res = await inject(
      JSON.stringify({ action: "list" }),
      { authorization: "Bearer read-only" },
      pool,
    );

    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.payload)).toEqual({ error: "insufficient scope" });
  });

  it("redacts secrets before the value is stored, embedded or sent to fact extraction", async () => {
    memoryDbUp();
    vi.mocked(writeMemory).mockResolvedValue({ key: "k", version: 1 } as never);
    vi.mocked(extractFactsForMemory).mockResolvedValue(undefined);
    const token = `${"ghs"}_abcdefghijklmnopqrstuvwxyz0123456789`;
    const redacted = "token is [REDACTED:api-key]";

    await post({
      action: "write",
      key: "k",
      value: `token is ${token}`,
      extract_facts: true,
    });

    expect(vi.mocked(writeMemory).mock.calls[0][0].value).toBe(redacted);
    expect(getQueryEmbedding).toHaveBeenCalledWith(redacted);
    expect(vi.mocked(extractFactsForMemory).mock.calls[0][1].value).toBe(
      redacted,
    );
  });
});

function memoryDbUp(): void {
  vi.mocked(isMemoryDbAvailable).mockReturnValue(true);
}

function memoryDbDown(): void {
  vi.mocked(isMemoryDbAvailable).mockReturnValue(false);
}

describe("POST /api/memory list scope", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("scopes a listing to the repo the caller names", async () => {
    memoryDbUp();
    vi.mocked(listMemories).mockResolvedValue({
      memories: [],
      total: 0,
    } as any);
    await post({ action: "list", repo: "o/r" });

    expect(listMemories).toHaveBeenCalledWith(undefined, 50, 0, "o/r");
  });
});

describe("POST /api/memory search backend", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    delete process.env.UTOPIA_API_URL;
    delete process.env.UTOPIA_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("answers Lore's hits, as a Lore search does, when the search names no backend on an install without Utopia", async () => {
    memoryDbUp();
    vi.mocked(searchMemories).mockResolvedValue([{ m: 1 }] as never);
    const res = await post({ action: "search", query: "q" });

    expect(res.result).toEqual([{ m: 1 }]);
  });

  it("answers no hits and a no-reader note for backend utopia, without searching Lore", async () => {
    memoryDbUp();
    const res = await post({ action: "search", query: "q", backend: "utopia" });

    expect({
      body: res.result,
      searched: vi.mocked(searchMemories).mock.calls.length,
    }).toEqual({
      body: { results: [], notes: ["search_memory: no Utopia reader yet"] },
      searched: 0,
    });
  });

  it("answers Lore's hits plus the no-reader note for backend both", async () => {
    memoryDbUp();
    vi.mocked(searchMemories).mockResolvedValue([{ m: 1 }] as never);
    const res = await post({ action: "search", query: "q", backend: "both" });

    expect(res.result).toEqual({
      results: [{ m: 1, backend: "lore" }],
      notes: ["search_memory: no Utopia reader yet"],
    });
  });

  it("returns 400 for a search backend of dgraph", async () => {
    const res = await post({ action: "search", query: "q", backend: "dgraph" });

    expect(res.statusCode).toBe(400);
  });

  describe("with a deployment that reads Utopia", () => {
    const utopiaHit = {
      key: "gotchas",
      value: "v",
      score: 1,
      agent_id: "a",
      source: "memory",
      backend: "utopia",
    };

    beforeEach(() => {
      process.env.UTOPIA_API_URL = "https://utopia.example";
      process.env.UTOPIA_TOKEN = "utp_pat_1";
    });

    it("answers Utopia's memory hits and no note for backend utopia when the deployment reads Utopia", async () => {
      memoryDbUp();
      vi.mocked(searchLayerMemories).mockResolvedValueOnce([
        utopiaHit,
      ] as never);
      const res = await post({
        action: "search",
        query: "q",
        backend: "utopia",
      });

      expect({
        body: res.result,
        searched: vi.mocked(searchMemories).mock.calls.length,
      }).toEqual({ body: { results: [utopiaHit], notes: [] }, searched: 0 });
    });

    it("answers Lore's hits labelled lore then Utopia's for backend both", async () => {
      memoryDbUp();
      vi.mocked(searchMemories).mockResolvedValue([{ m: 1 }] as never);
      vi.mocked(searchLayerMemories).mockResolvedValueOnce([
        utopiaHit,
      ] as never);
      const res = await post({ action: "search", query: "q", backend: "both" });

      expect(res.result).toEqual({
        results: [{ m: 1, backend: "lore" }, utopiaHit],
        notes: [],
      });
    });

    it("keeps the no-reader note when the knowledge layer holds no memory kind in any scope", async () => {
      memoryDbUp();
      vi.mocked(searchLayerMemories).mockResolvedValueOnce(null);
      const res = await post({
        action: "search",
        query: "q",
        backend: "utopia",
      });

      expect(res.result).toEqual({
        results: [],
        notes: ["search_memory: no Utopia reader yet"],
      });
    });

    it("forwards repo, agent_id and limit to the knowledge layer's memory search", async () => {
      memoryDbUp();
      vi.mocked(searchLayerMemories).mockResolvedValueOnce([]);
      await post({
        action: "search",
        query: "q",
        agent_id: "a",
        repo: "o/r",
        limit: 5,
        backend: "utopia",
      });

      expect(vi.mocked(searchLayerMemories).mock.calls[0][1]).toEqual({
        query: "q",
        agentId: "a",
        repo: "o/r",
        limit: 5,
      });
    });

    it("answers Lore's bare hit list when the repo o/r pins context_backend lore and the search names no backend", async () => {
      memoryDbUp();
      vi.mocked(searchMemories).mockResolvedValue([{ m: 1 }] as never);
      vi.mocked(repoContextSettings).mockResolvedValueOnce({
        crossRepo: false,
        contextBackend: "lore",
      });
      const res = await post({ action: "search", query: "q", repo: "o/r" });

      expect(res.result).toEqual([{ m: 1 }]);
    });

    it("answers Lore's bare hit list when the repo o/r names knowledge_layer lore over context_backend utopia and the search names no backend", async () => {
      memoryDbUp();
      vi.mocked(searchMemories).mockResolvedValue([{ m: 1 }] as never);
      vi.mocked(repoContextSettings).mockResolvedValueOnce({
        crossRepo: false,
        knowledgeLayer: "lore",
        contextBackend: "utopia",
      });
      const res = await post({ action: "search", query: "q", repo: "o/r" });

      expect(res.result).toEqual([{ m: 1 }]);
    });
  });
});
