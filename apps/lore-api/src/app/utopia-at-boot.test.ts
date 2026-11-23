import { describe, it, expect, vi } from "vitest";
import type { Pool } from "pg";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { checkUtopiaBasesAtBoot } from "./utopia-at-boot.js";

const ENV = {
  UTOPIA_API_URL: "http://127.0.0.1:9",
  UTOPIA_TOKEN: "utp_pat_lore",
  UTOPIA_WORKSPACE_ID: "ws-lore",
};

describe("checkUtopiaBasesAtBoot", () => {
  it("resolves and logs one utopia line when reading Lore's bases fails", async () => {
    const pool = makePool();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    pool.query.mockRejectedValue(new Error("no database"));
    await expect(
      checkUtopiaBasesAtBoot(pool as unknown as Pool, ENV),
    ).resolves.toBeUndefined();

    expect(logged.mock.calls.map(([line]) => String(line))).toEqual([
      expect.stringMatching(/^\[utopia\] cannot check .*no database/),
    ]);
    logged.mockRestore();
  });
});
