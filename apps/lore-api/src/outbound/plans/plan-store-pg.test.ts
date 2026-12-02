import { describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { pgPlanStore } from "./plan-store-pg.js";

describe("pgPlanStore", () => {
  it("answers no state, projection, versions or version for not-a-uuid, asking Postgres nothing", async () => {
    const asked: string[] = [];
    const pool = {
      query: async (text: string) => {
        asked.push(text);

        return { rows: [] };
      },
    } as unknown as Pool;
    const store = pgPlanStore(() => pool);

    expect({
      state: await store.loadState("not-a-uuid"),
      projection: await store.loadProjection("not-a-uuid"),
      versions: await store.listVersions("not-a-uuid"),
      version: await store.getVersion("not-a-uuid", 1),
      asked,
    }).toEqual({
      state: null,
      projection: null,
      versions: [],
      version: null,
      asked: [],
    });
  });
});
