import { describe, expect, it } from "vitest";
import type { PgPool } from "../../memory-store.js";
import { PgSpecTicketsSkips } from "./spec-tickets-skips-pg.js";

function recordedPool(rows: unknown[] = []): {
  pool: PgPool;
  calls: Array<{ sql: string; params: unknown[] | undefined }>;
} {
  const calls: Array<{ sql: string; params: unknown[] | undefined }> = [];

  return {
    calls,
    pool: {
      query: async (sql: string, params?: unknown[]) => {
        calls.push({ sql, params });

        return { rows };
      },
    } as unknown as PgPool,
  };
}

describe("PgSpecTicketsSkips", () => {
  it("upserts a skipped merge keyed on repo and pr_number", async () => {
    const { pool, calls } = recordedPool();
    const store = new PgSpecTicketsSkips(pool);

    await store.record({
      repo: "re-cinq/lore",
      prNumber: 5,
      prUrl: "https://github.com/re-cinq/lore/pull/5",
      title: "Add billing spec",
      reason: "not_default_branch",
      detail: "merged into develop, the default branch is main",
    });

    expect(calls[0]?.params).toEqual([
      "re-cinq/lore",
      5,
      "https://github.com/re-cinq/lore/pull/5",
      "Add billing spec",
      "not_default_branch",
      "merged into develop, the default branch is main",
    ]);
  });

  it("maps rows returned since the cutoff with ISO timestamps", async () => {
    const { pool } = recordedPool([
      {
        repo: "re-cinq/lore",
        pr_number: 5,
        pr_url: "https://github.com/re-cinq/lore/pull/5",
        title: "Add billing spec",
        reason: "not_default_branch",
        detail: "merged into develop, the default branch is main",
        created_at: new Date("2026-11-27T10:00:00.000Z"),
      },
    ]);
    const rows = await new PgSpecTicketsSkips(pool).listSince(
      "re-cinq/lore",
      "2026-11-20T10:00:00.000Z",
    );

    expect(rows).toEqual([
      {
        repo: "re-cinq/lore",
        prNumber: 5,
        prUrl: "https://github.com/re-cinq/lore/pull/5",
        title: "Add billing spec",
        reason: "not_default_branch",
        detail: "merged into develop, the default branch is main",
        createdAt: "2026-11-27T10:00:00.000Z",
      },
    ]);
  });

  it("reads a pull request's stored skip detail, or null when none was recorded", async () => {
    const present = new PgSpecTicketsSkips(
      recordedPool([
        { detail: "merged into develop, the default branch is main" },
      ]).pool,
    );
    const absent = new PgSpecTicketsSkips(recordedPool([]).pool);

    expect({
      present: await present.detailFor("re-cinq/lore", 5),
      absent: await absent.detailFor("re-cinq/lore", 9),
    }).toEqual({
      present: "merged into develop, the default branch is main",
      absent: null,
    });
  });

  it("propagates a database error when reading recent skips", async () => {
    const failing = new PgSpecTicketsSkips({
      query: async () => {
        throw new Error("connection terminated");
      },
    } as unknown as PgPool);

    await expect(
      failing.listSince("re-cinq/lore", "2026-11-20T10:00:00.000Z"),
    ).rejects.toThrow("connection terminated");
  });
});
