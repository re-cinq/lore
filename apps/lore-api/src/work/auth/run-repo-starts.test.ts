import { describe, it, expect } from "vitest";
import { runRepoOf } from "./run-repo.js";

describe("runRepoOf", () => {
  it("resolves a run recorded only in lore.run_starts to its repository's full name", async () => {
    const pool = {
      query: async (sql: string, params: unknown[]) => ({
        rows:
          sql.includes("lore.run_starts") &&
          sql.includes("lore.repos") &&
          params[0] === "run-start-only"
            ? [{ full_name: "acme/app" }]
            : [],
      }),
    };

    expect(await runRepoOf(pool as never, "run-start-only")).toBe("acme/app");
  });
});
