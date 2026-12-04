import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const fakeChunks = {
  specChunks: vi.fn(async () => ["spec-1"]),
  codeSymbols: vi.fn(async () => ["symbol-1"]),
  specChunksWithIngest: vi.fn(async () => ["spec-2"]),
  testChunkRanges: vi.fn(async () => ["range-1"]),
  specChunksForBackfill: vi.fn(async () => ["spec-3"]),
  testChunksForBackfill: vi.fn(async () => ["chunk-1"]),
  hasChunk: vi.fn(async () => true),
  summary: vi.fn(async () => ({ count: 4, conventionFiles: ["CLAUDE.md"] })),
};

vi.mock("../../../outbound/project-boot.js", () => ({
  projectFor: vi.fn(async () => ({ chunks: fakeChunks })),
}));

import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };
const get = (kind: string, query = "") =>
  buildServer(() => makePool() as never).inject({
    method: "GET",
    url: `/api/repos/re-cinq/lore/chunks/${kind}${query}`,
    headers: AUTH,
  });

describe("GET /api/repos/{owner}/{repo}/chunks/{kind}", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("returns 404 for an unknown kind", async () => {
    const res = await get("nonsense");

    expect(res.statusCode).toBe(404);
  });

  it("returns spec chunks for kind=spec", async () => {
    const res = await get("spec");

    expect(res.result).toEqual({ specs: ["spec-1"] });
  });

  it("returns re-cinq/lore's chunk summary, 4 chunks and CLAUDE.md, for kind=summary", async () => {
    const res = await get("summary");

    expect(res.result).toEqual({
      summary: { count: 4, conventionFiles: ["CLAUDE.md"] },
    });
  });

  it("returns code symbols for kind=code-symbols", async () => {
    const res = await get("code-symbols");

    expect(res.result).toEqual({ symbols: ["symbol-1"] });
  });

  it("returns ingest-annotated spec chunks for kind=spec-ingest", async () => {
    const res = await get("spec-ingest");

    expect(res.result).toEqual({ specs: ["spec-2"] });
  });

  it("returns test chunk ranges for kind=test-ranges", async () => {
    const res = await get("test-ranges");

    expect(res.result).toEqual({ ranges: ["range-1"] });
  });

  it("returns backfill spec chunks for kind=spec-backfill", async () => {
    const res = await get("spec-backfill");

    expect(res.result).toEqual({ specs: ["spec-3"] });
  });

  it("returns backfill test chunks for kind=test-backfill", async () => {
    const res = await get("test-backfill");

    expect(res.result).toEqual({ chunks: ["chunk-1"] });
  });

  it("returns whether a chunk exists for kind=has with a content_type", async () => {
    const res = await get("has", "?content_type=spec&file_suffix=.md");

    expect(res.result).toEqual({ has: true });
    expect(fakeChunks.hasChunk).toHaveBeenCalledWith("spec", ".md");
  });

  it("returns 400 for kind=has without a content_type", async () => {
    const res = await get("has");

    expect(res.statusCode).toBe(400);
  });

  it("returns 500 when the chunk read throws", async () => {
    fakeChunks.specChunks.mockRejectedValueOnce(new Error("db down"));

    const res = await get("spec");

    expect(res.statusCode).toBe(500);
  });
});
