import { describe, it, expect } from "vitest";
import { computeFreshness, embeddingWarning } from "./context-assembly.js";
import {
  embeddingHealth,
  getQueryEmbedding,
  resetEmbeddingHealth,
} from "../../embeddings/embedding-service.js";
import { Embeddings } from "../../embeddings/embeddings.js";
import { OpenAiEmbeddingProvider } from "../../embeddings/openai-embedding-provider.js";

const DAY_MS = 86400000;

describe("embeddingWarning", () => {
  it("adds the keyword-only warning line naming 3 failures and HTTP 403 when embeddings are degraded", () => {
    expect(
      embeddingWarning({
        lastOkAt: null,
        lastFailureAt: "2026-09-09T10:05:00.000Z",
        lastStatus: 403,
        consecutiveFailures: 3,
      }),
    ).toBe(
      "> ⚠ **Embeddings unavailable** — ranking is keyword-only (the embedder failed 3 times in a row, last: HTTP 403). Semantic matches and memory search are missing from this bundle.\n\n",
    );
  });

  it("adds nothing after 2 failures, below the degraded threshold", () => {
    expect(
      embeddingWarning({
        lastOkAt: null,
        lastFailureAt: "2026-09-09T10:05:00.000Z",
        lastStatus: 403,
        consecutiveFailures: 2,
      }),
    ).toBe("");
  });
});

describe("embeddingWarning on an install with no embeddings key", () => {
  it("adds nothing after five searches: keyword search is that install's choice, not a fault", async () => {
    resetEmbeddingHealth();
    Embeddings.setInstance(new OpenAiEmbeddingProvider());

    try {
      for (const query of ["a", "b", "c", "d", "e"]) {
        await getQueryEmbedding(query);
      }

      expect(embeddingWarning(embeddingHealth())).toBe("");
    } finally {
      Embeddings.reset();
      resetEmbeddingHealth();
    }
  });

  it("still warns after three refused calls where a key is set", async () => {
    resetEmbeddingHealth();
    Embeddings.setInstance(
      new OpenAiEmbeddingProvider({
        apiKey: "revoked",
        fetchFn: (async () =>
          ({ ok: false, status: 401 }) as Response) as typeof fetch,
      }),
    );

    try {
      for (const query of ["a", "b", "c"]) {
        await getQueryEmbedding(query);
      }

      expect(embeddingWarning(embeddingHealth())).toContain(
        "the embedder failed 3 times in a row, last: HTTP 401",
      );
    } finally {
      Embeddings.reset();
      resetEmbeddingHealth();
    }
  });
});

describe("computeFreshness", () => {
  const now = new Date("2026-08-05T12:00:00.000Z");

  it("returns fresh when ingested three days ago", () => {
    const lastIngestedAt = new Date(now.getTime() - 3 * DAY_MS);

    expect(computeFreshness(lastIngestedAt, now)).toEqual("fresh");
  });

  it("returns stale when ingested ten days ago", () => {
    const lastIngestedAt = new Date(now.getTime() - 10 * DAY_MS);

    expect(computeFreshness(lastIngestedAt, now)).toEqual("stale");
  });

  it("returns never-ingested when last ingested is null", () => {
    expect(computeFreshness(null, now)).toEqual("never-ingested");
  });

  it("returns fresh when ingested exactly seven days ago", () => {
    const lastIngestedAt = new Date(now.getTime() - 7 * DAY_MS);

    expect(computeFreshness(lastIngestedAt, now)).toEqual("fresh");
  });

  it("returns stale from an ISO string ingested twenty days ago", () => {
    expect(computeFreshness("2026-07-16T12:00:00.000Z", now)).toEqual("stale");
  });
});
