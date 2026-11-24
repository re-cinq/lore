import { describe, it, expect, vi } from "vitest";
import type { Pool } from "pg";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { refreshDefaultBranchesAtBoot } from "./repo-identity-at-boot.js";

describe("refreshDefaultBranchesAtBoot", () => {
  it("resolves and logs one line when the default branch refresh fails", async () => {
    const pool = makePool();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    pool.query.mockRejectedValue(new Error("no database"));
    await expect(
      refreshDefaultBranchesAtBoot(pool as unknown as Pool),
    ).resolves.toBeUndefined();

    expect(logged.mock.calls.map(([line]) => String(line))).toEqual([
      expect.stringMatching(/^\[lore-api\] default branch refresh failed/),
    ]);
    logged.mockRestore();
  });
});
