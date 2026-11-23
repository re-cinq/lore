import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

vi.mock("@re-cinq/lore-server-core/features/memory/graph.js", () => ({
  queryLiveGraph: vi.fn(),
  extractAndUpdateGraph: vi.fn(),
}));

import { queryLiveGraph } from "@re-cinq/lore-server-core/features/memory/graph.js";

const originalEnv = { ...process.env };
const get = (pool: unknown, url: string) =>
  buildServer(() => pool as any).inject({ method: "GET", url, headers: AUTH });

describe("GET /api/graph", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("returns the queryLiveGraph results, passing through entity/relation_type/repo", async () => {
    const rows = [
      { entity: "auth-service", relation: "uses", related_entity: "postgres" },
    ];

    vi.mocked(queryLiveGraph).mockResolvedValue(rows as any);
    const pool = makePool();
    const res = await get(
      pool,
      "/api/graph?entity=auth-service&relation_type=uses&repo=o/r",
    );

    expect(vi.mocked(queryLiveGraph).mock.calls[0]).toEqual([
      pool,
      {
        entity: "auth-service",
        relationType: "uses",
        repo: "o/r",
        readableRepos: null,
        includeInvalidated: false,
      },
    ]);
    expect(res.result).toEqual(rows);
  });

  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/github-decides-repo-access/spec.md#SC-018
  it("limits the graph to the repositories a signed-in person can read", async () => {
    vi.mocked(queryLiveGraph).mockResolvedValue([] as any);
    const pool = makePool();

    await buildServer(() => pool as any).inject({
      method: "GET",
      url: "/api/graph?entity=x",
      auth: {
        strategy: "bearer-scope",
        credentials: { scope: ["read"], user: { repos: ["acme/a"] } },
      },
    });

    expect(vi.mocked(queryLiveGraph).mock.calls[0]?.[1]).toMatchObject({
      readableRepos: ["acme/a"],
    });
  });

  it("parses include_invalidated=true", async () => {
    vi.mocked(queryLiveGraph).mockResolvedValue([] as any);
    const pool = makePool();

    await get(pool, "/api/graph?entity=x&include_invalidated=true");
    expect(vi.mocked(queryLiveGraph).mock.calls[0]).toEqual([
      pool,
      {
        entity: "x",
        relationType: undefined,
        repo: undefined,
        readableRepos: null,
        includeInvalidated: true,
      },
    ]);
  });

  it("returns 503 when no pool (graph needs Postgres)", async () => {
    const res = await get(null, "/api/graph?entity=x");

    expect(res.statusCode).toBe(503);
  });

  it("returns 500 when queryLiveGraph throws", async () => {
    vi.mocked(queryLiveGraph).mockRejectedValue(new Error("graph fail"));
    const res = await get(makePool(), "/api/graph?entity=x");

    expect(res.statusCode).toBe(500);
  });

  it("returns 400 when repo is not owner/name", async () => {
    const res = await get(makePool(), "/api/graph?entity=x&repo=bad");

    expect(res.statusCode).toBe(400);
  });
});
