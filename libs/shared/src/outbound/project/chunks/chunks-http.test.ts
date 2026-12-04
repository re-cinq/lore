import { describe, it, expect } from "vitest";
import { ChunksHttp } from "./chunks-http.js";

function fakeFetch(routes: Record<string, unknown>): {
  fetchImpl: typeof fetch;
  calls: Array<{ url: string; headers: Record<string, string> }>;
} {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({
      url,
      headers: (init?.headers as Record<string, string>) ?? {},
    });
    const path = url.replace(/^https?:\/\/[^/]+/, "");
    const body = routes[path];

    if (body === undefined) {
      return { ok: false, status: 404 } as Response;
    }

    return { ok: true, status: 200, json: async () => body } as Response;
  }) as unknown as typeof fetch;

  return { fetchImpl, calls };
}

describe("ChunksHttp", () => {
  it("reads spec chunks, sending the bearer token to the repo-scoped endpoint", async () => {
    const { fetchImpl, calls } = fakeFetch({
      "/api/repos/o/r/chunks/spec": {
        specs: [{ id: "1", repo: "o/r", filePath: "s.md", content: "x" }],
      },
    });
    const http = new ChunksHttp("https://api", "o/r", "tok", fetchImpl);

    expect(await http.specChunks("o/r")).toEqual([
      { id: "1", repo: "o/r", filePath: "s.md", content: "x" },
    ]);
    expect(calls[0].url).toBe("https://api/api/repos/o/r/chunks/spec");
    expect(calls[0].headers.authorization).toBe("Bearer tok");
  });

  it("maps hasChunk to its query endpoint", async () => {
    const { fetchImpl, calls } = fakeFetch({
      "/api/repos/o/r/chunks/has?content_type=doc&file_suffix=CLAUDE.md": {
        has: true,
      },
    });
    const http = new ChunksHttp("https://api", "o/r", undefined, fetchImpl);

    expect(await http.hasChunk("o/r", "doc", "CLAUDE.md")).toBe(true);
    expect(calls.map((c) => c.url)).toEqual([
      "https://api/api/repos/o/r/chunks/has?content_type=doc&file_suffix=CLAUDE.md",
    ]);
  });

  it("reads backfill chunks (with embeddings) via their kinds", async () => {
    const { fetchImpl } = fakeFetch({
      "/api/repos/o/r/chunks/spec-backfill": {
        specs: [
          {
            repo: "o/r",
            filePath: "s.md",
            content: "x",
            ingestedAt: "t",
            embedding: [0.1],
          },
        ],
      },
      "/api/repos/o/r/chunks/test-backfill": {
        chunks: [
          {
            filePath: "a.test.ts",
            content: "c",
            metadata: {},
            embedding: [0.2],
          },
        ],
      },
    });
    const http = new ChunksHttp("https://api", "o/r", undefined, fetchImpl);

    expect((await http.specChunksForBackfill("o/r"))[0].embedding).toEqual([
      0.1,
    ]);
    expect((await http.testChunksForBackfill("o/r"))[0].filePath).toBe(
      "a.test.ts",
    );
  });

  it("throws on a non-ok response and on the Floor-only write surface", async () => {
    const { fetchImpl } = fakeFetch({});
    const http = new ChunksHttp("https://api", "o/r", undefined, fetchImpl);

    await expect(http.specChunks("o/r")).rejects.toThrow(
      /chunks.spec failed: 404/,
    );
    await expect(http.insertChunk("s", {} as never)).rejects.toThrow(
      /Floor-only/,
    );
    await expect(http.relocateLegacyChunks("s", "o/r")).rejects.toThrow(
      /Floor-only/,
    );
  });

  it("reads the chunk summary of o/r from its summary kind", async () => {
    const { fetchImpl, calls } = fakeFetch({
      "/api/repos/o/r/chunks/summary": {
        summary: { count: 7, conventionFiles: ["AGENTS.md"] },
      },
    });
    const http = new ChunksHttp("https://api", "o/r", undefined, fetchImpl);

    expect({
      summary: await http.chunkSummary("o/r"),
      url: calls[0].url,
    }).toEqual({
      summary: { count: 7, conventionFiles: ["AGENTS.md"] },
      url: "https://api/api/repos/o/r/chunks/summary",
    });
  });
});
