import { describe, it, expect } from "vitest";
import type { Pool } from "pg";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { knowledgeLayerFor } from "./knowledge-layer.js";

const UTOPIA = {
  UTOPIA_API_URL: "https://utopia.example",
  UTOPIA_TOKEN: "utp_pat_x",
  GITHUB_ORG: "re-cinq",
};

function emptyPool(asked: unknown[][] = []): Pool {
  const pool = makePool();

  pool.query.mockImplementation(async (_sql: string, params: unknown[]) => {
    asked.push(params);

    return { rows: [] };
  });

  return pool as unknown as Pool;
}

describe("knowledgeLayerFor", () => {
  it("answers no layer on a deployment without a database", () => {
    expect(knowledgeLayerFor(null, UTOPIA)).toBeNull();
  });

  it("answers no layer on a deployment without a Utopia reader", () => {
    expect(
      knowledgeLayerFor(emptyPool(), { GITHUB_ORG: "re-cinq" }),
    ).toBeNull();
  });

  it("answers one Utopia layer that looks up re-cinq/lore's store and the org's re-cinq/memory store", async () => {
    const asked: unknown[][] = [];
    const layer = knowledgeLayerFor(emptyPool(asked), UTOPIA);

    const held = await Promise.all([
      layer?.holds({ repo: "re-cinq/lore" }, ["memories"]),
      layer?.holds({ org: true }, ["memories"]),
    ]);

    expect({ held, bases: asked.map(([base]) => base) }).toEqual({
      held: [[], []],
      bases: ["re-cinq/lore", "re-cinq/memory"],
    });
  });
});
