import { describe, it, expect, vi } from "vitest";

vi.mock("../../embeddings/embedding-service.js", () => ({
  getQueryEmbedding: async () => null,
  embeddingHealth: () => ({
    lastOkAt: null,
    lastFailureAt: null,
    lastStatus: null,
    consecutiveFailures: 0,
  }),
  embedderDegraded: () => false,
}));

import { PgKnowledge } from "./knowledge-pg.js";
import type { PgPool } from "../../memory-store.js";

function fakePool(
  capture: Array<{ text: string; params?: unknown[] }>,
  byCall: unknown[][],
): PgPool {
  let call = 0;

  return {
    query: async <T>(
      text: string,
      params?: unknown[],
    ): Promise<{ rows: T[] }> => {
      capture.push({ text, params });

      return { rows: (byCall[call++] ?? []) as T[] };
    },
  };
}

describe("PgKnowledge", () => {
  it("queries the live graph bound to the repo and maps to GraphEdge", async () => {
    const capture: Array<{ text: string; params?: unknown[] }> = [];
    const pg = new PgKnowledge(
      fakePool(capture, [
        [
          {
            entity: "lore",
            entity_type: "service",
            relation: "uses",
            related_entity: "pgvector",
            related_type: "tech",
            direction: "outgoing",
            properties: {},
            valid_from: "t",
          },
        ],
      ]),
    );

    const edges = await pg.queryLiveGraph("re-cinq/lore");

    expect(capture[0].params).toEqual([null, "re-cinq/lore"]);
    expect(edges).toEqual([
      {
        entity: "lore",
        entity_type: "service",
        relation: "uses",
        related_entity: "pgvector",
        related_type: "tech",
        direction: "outgoing",
        properties: {},
        valid_from: "t",
      },
    ]);
  });

  it("resolves the provisioned team schema then lists specs from its chunks", async () => {
    const capture: Array<{ text: string; params?: unknown[] }> = [];
    const pg = new PgKnowledge(
      fakePool(capture, [
        [{ team: "platform" }],
        [{ table_schema: "platform" }],
        [{ file_path: "specs/x/spec.md" }],
      ]),
    );

    const specs = await pg.listSpecs("re-cinq/lore");

    expect(capture[0].text).toContain("SELECT team FROM lore.repos");
    expect(capture[1].text).toContain("table_name = 'chunks'");
    expect(capture[2].text).toContain("FROM platform.chunks");
    expect(specs).toEqual([
      { path: "specs/x/spec.md", title: "specs/x/spec.md" },
    ]);
  });

  it("falls back to org_shared when the team is not a valid schema", async () => {
    const capture: Array<{ text: string; params?: unknown[] }> = [];
    const pg = new PgKnowledge(fakePool(capture, [[{ team: null }], []]));

    await pg.listAdrs("re-cinq/lore");

    expect(capture[1].text).toContain("FROM org_shared.chunks");
  });

  it("falls back to org_shared when the team schema is not provisioned", async () => {
    const capture: Array<{ text: string; params?: unknown[] }> = [];
    const pg = new PgKnowledge(
      fakePool(capture, [[{ team: "growth" }], [], []]),
    );

    await pg.listAdrs("re-cinq/lore");

    expect(capture[1].text).toContain("table_name = 'chunks'");
    expect(capture[2].text).toContain("FROM org_shared.chunks");
  });

  it("assembles repo context through the relocated engine, bound to the repo", async () => {
    const sqlKeyedPool: PgPool = {
      query: async <T>(text: string): Promise<{ rows: T[] }> => {
        if (text.includes("content_type = ANY")) {
          return {
            rows: [
              {
                content: "CLAUDE.md conventions",
                file_path: "CLAUDE.md",
                content_type: "doc",
              },
            ] as T[],
          };
        }

        return { rows: [] as T[] };
      },
    };
    const pg = new PgKnowledge(sqlKeyedPool);

    const result = await pg.assembleContext(
      "re-cinq/lore",
      "how do conventions work",
    );

    expect(result.text).toContain("CLAUDE.md conventions");
  });

  it("reads 3 developers on re-cinq/lore from the session episodes, the last at 2026-12-03", async () => {
    const capture: Array<{ text: string; params?: unknown[] }> = [];
    const pg = new PgKnowledge(
      fakePool(capture, [
        [{ developers: 3, last_at: new Date("2026-12-03T10:00:00.000Z") }],
      ]),
    );

    const activity = await pg.sessionActivity("re-cinq/lore");

    expect({
      activity,
      sql: capture[0].text,
      params: capture[0].params,
    }).toEqual({
      activity: { developers: 3, lastAt: "2026-12-03T10:00:00.000Z" },
      sql: expect.stringContaining(
        "FROM memory.episodes WHERE source = 'session' AND ref = $1",
      ),
      params: ["re-cinq/lore"],
    });
  });

  it("answers 0 developers and no last session when the aggregate has no last_at", async () => {
    const pg = new PgKnowledge(
      fakePool([], [[{ developers: 0, last_at: null }]]),
    );

    expect(await pg.sessionActivity("re-cinq/lore")).toEqual({
      developers: 0,
      lastAt: null,
    });
  });

  it("answers 0 developers when the aggregate returns no row", async () => {
    const pg = new PgKnowledge(fakePool([], [[]]));

    expect(await pg.sessionActivity("re-cinq/lore")).toEqual({
      developers: 0,
      lastAt: null,
    });
  });
});
