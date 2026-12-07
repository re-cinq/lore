import { afterEach, describe, expect, it } from "vitest";
import { createGraphlessProject } from "./graphless-project.js";
import type { PgPool } from "../memory-store.js";

const originalEnv = { ...process.env };
const NO_READS: PgPool = {
  query: async () => {
    throw new Error("the pool was read");
  },
};

afterEach(() => {
  process.env = { ...originalEnv };
});

describe("createGraphlessProject", () => {
  it("fails composing re-cinq/lore's Project naming LORE_KNOWLEDGE_LAYER when it is both, before any trace read", () => {
    delete process.env.LORE_DGRAPH_HTTP;
    process.env.LORE_KNOWLEDGE_LAYER = "both";

    expect(() =>
      createGraphlessProject("re-cinq/lore", {
        pool: NO_READS,
        service: "stations",
        providers: {},
      }),
    ).toThrow("LORE_KNOWLEDGE_LAYER must be lore or utopia, not both");
  });

  it("fails composing re-cinq/lore's Project naming LORE_TRACE_BACKEND for a backend it does not know", () => {
    delete process.env.LORE_DGRAPH_HTTP;
    process.env.LORE_TRACE_BACKEND = "dgraph";

    expect(() =>
      createGraphlessProject("re-cinq/lore", {
        pool: NO_READS,
        service: "stations",
        providers: {},
      }),
    ).toThrow("LORE_TRACE_BACKEND must be lore, utopia or both, not dgraph");
  });
});
