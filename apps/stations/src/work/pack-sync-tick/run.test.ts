import { afterEach, describe, expect, it } from "vitest";
import { runPackSyncTick } from "./run.js";

const originalEnv = { ...process.env };

describe("runPackSyncTick", () => {
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("answers that the pack sync runs in lore-api, and syncs nothing, when LORE_API_URL is unset", async () => {
    delete process.env.LORE_API_URL;

    await expect(runPackSyncTick()).resolves.toBe(
      "no LORE_API_URL configured: the pack sync runs in lore-api",
    );
  });
});
