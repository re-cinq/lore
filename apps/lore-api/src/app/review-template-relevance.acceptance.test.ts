import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import type { Pool } from "pg";
import { Embeddings, FakeEmbeddingProvider } from "@re-cinq/lore-shared";
import { loadDefaultTemplates } from "@re-cinq/lore-server-core/features/context/context-assembly.js";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import {
  LEGACY_TOKEN,
  AUTH,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "./build-server.js";
import { assembleForEval } from "../work/context-evals/assembled-for-eval.js";

const QUERY = "review auth middleware changes";
const REPO = "owner/repo";
const originalEnv = { ...process.env };

beforeAll(() => {
  loadDefaultTemplates();
});

describe("review template relevance over generic context search", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    delete process.env.LORE_DGRAPH_HTTP;
    delete process.env.LORE_TRACE_BACKEND;
    delete process.env.UTOPIA_API_URL;
    Embeddings.setInstance(new FakeEmbeddingProvider(() => null));
  });

  afterEach(() => {
    Embeddings.reset();
    process.env = { ...originalEnv };
  });

  it("forwards templateName 'review' in assembleForEval to surface review sections and omit episode filler", async () => {
    const pool = reviewPool();
    const result = await assembleForEval(pool, REPO, QUERY, {
      backend: "lore",
      templateName: "review",
    });

    expect(result.text).toContain('template="review"');
    expect(result.sources.map((source) => source.section)).toEqual([
      "rules",
      "repo",
      "code",
      "adrs",
      "memories",
    ]);
    expect(result.text).not.toContain("session:ep-1");
  });

  it("surfaces review-relevant sources without episode noise compared to generic /api/search-context", async () => {
    const pool = reviewPool();

    setPool(pool);
    const searchRes = await buildServer(() => pool).inject({
      method: "GET",
      url: `/api/search-context?query=${encodeURIComponent(QUERY)}&backend=lore&repo=${encodeURIComponent(REPO)}`,
      headers: AUTH,
    });
    const searchBody = JSON.parse(searchRes.payload) as {
      results: Array<{ source_path: string | null }>;
    };
    const genericPaths = searchBody.results.map((hit) => hit.source_path);
    const reviewEval = await assembleForEval(pool, REPO, QUERY, {
      backend: "lore",
      templateName: "review",
    });

    expect(genericPaths).toContain("episodes/session-1.md");
    expect(reviewEval.sources.map((source) => source.path)).toEqual([
      ".claude/rules/auth.md",
      "CLAUDE.md",
      "src/auth/middleware.ts",
      "adrs/ADR-032.md",
      "review/auth-middleware",
    ]);
    expect(
      reviewEval.sources.some((source) => source.section === "episodes"),
    ).toBe(false);
  });
});

function reviewPool(): Pool {
  return {
    query: async (sql: string, params: unknown[] = []) => ({
      rows: rowsForQuery(sql, params),
    }),
  } as unknown as Pool;
}

function rowsForQuery(sql: string, params: unknown[]): unknown[] {
  if (sql === "SELECT 1") {
    return [{ ok: 1 }];
  }

  if (sql.includes("SELECT settings FROM lore.repos")) {
    return [{ settings: { context_backend: "lore" } }];
  }

  if (sql.includes("plainto_tsquery")) {
    return genericSearchRows();
  }

  return assemblyRows(sql, params);
}

function assemblyRows(sql: string, params: unknown[]): unknown[] {
  if (sql.includes("content_type = 'rule'")) {
    return [
      {
        content: "Verify bearerScope on auth routes.",
        file_path: ".claude/rules/auth.md",
      },
    ];
  }

  if (sql.includes("content_type = ANY")) {
    return typedChunkRows(params);
  }

  return memoryRows(sql, params);
}

const CHUNKS_BY_TYPE: Record<string, Record<string, unknown>> = {
  doc: {
    content: "All auth middleware changes must enforce repo access.",
    file_path: "CLAUDE.md",
    content_type: "doc",
    score: 0.9,
  },
  code: {
    content: "export function authMiddleware() { return true; }",
    file_path: "src/auth/middleware.ts",
    content_type: "code",
    score: 0.9,
  },
  adr: {
    content: "ADR-032: Auth decisions stay in lore-api.",
    file_path: "adrs/ADR-032.md",
    content_type: "adr",
    score: 0.9,
  },
};

function typedChunkRows(params: unknown[]): unknown[] {
  const types = (params.find(Array.isArray) as string[] | undefined) ?? [];
  const matchedType = types.find((type) => type in CHUNKS_BY_TYPE);

  return matchedType ? [CHUNKS_BY_TYPE[matchedType]] : [];
}

function memoryRows(sql: string, params: unknown[]): unknown[] {
  if (sql.includes("FROM memory.memories")) {
    return [
      {
        id: "mem-1",
        key: "review/auth-middleware",
        value: "Check token scope on every auth middleware change.",
        agent_id: "reviewer",
        source: "memory",
        kw_rank: "1",
      },
    ];
  }

  const sources = params[3] as string[] | null | undefined;

  if (sql.includes("FROM memory.facts") && sources?.includes("episode")) {
    return [
      {
        id: "ep-1",
        key: "session:ep-1",
        value: "Episode log: auth middleware build retried on CI runner.",
        agent_id: "ci",
        source: "episode",
        kw_rank: "1",
      },
    ];
  }

  return [];
}

function genericSearchRows(): unknown[] {
  return [
    {
      id: "ep-chunk-1",
      content: "Episode log: auth middleware CI runner restarted.",
      metadata: {
        file_path: "episodes/session-1.md",
        content_type: "episode",
      },
      rrf_score: "0.95",
    },
    {
      id: "ep-chunk-2",
      content: "Episode log: unrelated auth deploy notice.",
      metadata: {
        file_path: "episodes/session-2.md",
        content_type: "episode",
      },
      rrf_score: "0.85",
    },
    {
      id: "doc-chunk-1",
      content: "All auth middleware changes must enforce repo access.",
      metadata: { file_path: "CLAUDE.md", content_type: "doc" },
      rrf_score: "0.40",
    },
  ];
}
