import { describe, it, expect, vi } from "vitest";

vi.mock("../../embeddings/embedding-service.js", () => ({
  getQueryEmbedding: async () => null,
}));

import { searchMemories } from "./memory-search.js";

type Call = { sql: string; params: unknown[] };

function recordingPool() {
  const calls: Call[] = [];

  return {
    calls,
    query: async <T>(
      sql: string,
      params: unknown[] = [],
    ): Promise<{ rows: T[] }> => {
      calls.push({ sql, params });

      return { rows: [] };
    },
  };
}

describe("searchMemories readable repositories", () => {
  // eslint-disable-next-line re-lint/max-comment-lines
  // lore:validates specs/github-decides-repo-access/spec.md#SC-018
  it("binds the readable repositories acme/a and acme/b to the memory and fact keyword legs and gates both on the row's repository", async () => {
    const pool = recordingPool();

    await searchMemories(pool, "deploy", {
      readableRepos: ["Acme/A", "acme/b"],
    });

    const keywordCalls = pool.calls.filter((c) =>
      /websearch_to_tsquery\('english', \$1\)/.test(c.sql),
    );

    expect(
      keywordCalls.map((c) => ({
        bound: c.params.some(
          (p) => Array.isArray(p) && p.join() === "acme/a,acme/b",
        ),
        gated: /lower\([^\n]*repo[^\n]*\) = ANY\(\$\d::text\[\]\)/.test(c.sql),
      })),
    ).toEqual([
      { bound: true, gated: true },
      { bound: true, gated: true },
    ]);
  });
});
