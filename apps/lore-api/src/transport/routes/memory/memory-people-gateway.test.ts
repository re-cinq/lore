import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

vi.mock("@re-cinq/lore-server-core/platform/db.js", () => ({
  getHealthStatus: vi.fn(),
  isDbAvailable: vi.fn(),
  getQueryEmbedding: vi.fn(),
}));
vi.mock("@re-cinq/lore-server-core/features/memory/memory.js", () => ({
  isMemoryDbAvailable: vi.fn(() => true),
  writeMemory: vi.fn(),
  readMemory: vi.fn(async () => ({ key: "k", value: "v" })),
  deleteMemory: vi.fn(),
  listMemories: vi.fn(async () => ({ memories: [], total: 0 })),
}));
vi.mock("@re-cinq/lore-shared/project/knowledge/memory-search.js", () => ({
  searchMemories: vi.fn(async () => []),
}));
vi.mock("../../../work/memory/fact-extraction.js", () => ({
  extractFactsForMemory: vi.fn(),
}));
vi.mock("../../../work/utopia/memory/utopia-memory-push.js", () => ({
  mirrorMemory: vi.fn(),
}));

import {
  deleteMemory,
  writeMemory,
} from "@re-cinq/lore-server-core/features/memory/memory.js";

const originalEnv = { ...process.env };
const SESSION_ROW = {
  id: "t1",
  kind: "service",
  scopes: ["admin"],
  startedAt: new Date("2026-12-21T09:00:00.000Z"),
  expiresAt: new Date("2099-01-01T00:00:00.000Z"),
};

describe("POST /api/memory with the token the people gateway got for a person", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    delete process.env.LORE_INGEST_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("reads, searches and lists memories, and refuses a write and a delete with 403 before either reaches the store", async () => {
    expect({
      read: await ask({ action: "read", key: "k" }),
      search: await ask({ action: "search", query: "q", backend: "lore" }),
      list: await ask({ action: "list" }),
      write: await ask({ action: "write", key: "k", value: "v" }),
      delete: await ask({ action: "delete", key: "k" }),
      stored: vi.mocked(writeMemory).mock.calls.length,
      deleted: vi.mocked(deleteMemory).mock.calls.length,
    }).toEqual({
      read: 200,
      search: 200,
      list: 200,
      write: 403,
      delete: 403,
      stored: 0,
      deleted: 0,
    });
  });
});

async function ask(body: unknown): Promise<number> {
  const pool = poolOfAPersonThroughTheGateway();
  const res = await buildServer(() => pool as never).inject({
    method: "POST",
    url: "/api/memory",
    headers: { authorization: "Bearer exchanged-token" },
    payload: JSON.stringify(body),
  });

  return res.statusCode;
}

function poolOfAPersonThroughTheGateway() {
  const pool = makePool();

  pool.query.mockImplementation(async (sql: string) => {
    if (sql.includes("lore.oauth_exchanged")) {
      return { rows: [{ subjectHash: "subject-hash" }] };
    }

    return { rows: sql.includes("audience IS NOT NULL") ? [SESSION_ROW] : [] };
  });

  return pool;
}
