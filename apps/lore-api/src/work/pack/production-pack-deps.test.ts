import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { productionPackDeps } from "./production-pack-deps.js";

const FLOOR_ENV = {
  FLOOR_API_URL: "http://floor.test",
  FLOOR_SERVICE_TOKEN: "floor-token",
};

function depsFor(env: Record<string, string>) {
  return productionPackDeps({} as Pool, { ...FLOOR_ENV, ...env });
}

describe("productionPackDeps", () => {
  it("reads the install's release v1.2.3 from LORE_RELEASE, and an empty or unset LORE_RELEASE as unknown", async () => {
    const released = depsFor({ LORE_RELEASE: "v1.2.3" });
    const empty = depsFor({ LORE_RELEASE: "" });
    const unset = depsFor({});

    expect([
      await released.loreRelease(),
      await empty.loreRelease(),
      await unset.loreRelease(),
    ]).toEqual(["v1.2.3", null, null]);
  });
});
