import { describe, it, expect } from "vitest";
import { PgTaskStore } from "./task-store-pg.js";
import type { PgPool } from "../../memory-store.js";

function capturingPool(
  capture: Array<{ text: string; params?: unknown[] }>,
): PgPool {
  return {
    query: async <T>(
      text: string,
      params?: unknown[],
    ): Promise<{ rows: T[] }> => {
      capture.push({ text, params });

      return { rows: [] };
    },
  };
}

describe("PgTaskStore.listByGroup", () => {
  it("binds a hostile group id as a parameter and scopes the read to that task_group_id", async () => {
    const capture: Array<{ text: string; params?: unknown[] }> = [];
    const store = new PgTaskStore(capturingPool(capture));
    const hostile = "grp' OR '1'='1";

    await store.listByGroup(hostile);

    expect(capture).toEqual([
      {
        text: expect.stringMatching(
          /FROM pipeline\.tasks WHERE task_group_id = \$1\s*$/,
        ),
        params: [hostile],
      },
    ]);
    expect(capture[0].text).not.toContain(hostile);
  });
});
