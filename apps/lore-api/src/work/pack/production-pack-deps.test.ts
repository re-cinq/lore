import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { productionPackDeps } from "./production-pack-deps.js";

const FLOOR_ENV = {
  FLOOR_API_URL: "http://floor.test",
  FLOOR_SERVICE_TOKEN: "floor-token",
};

function depsFor(env: Record<string, string>) {
  return productionPackDeps({} as Pool, { ...FLOOR_ENV, ...env });
}

describe("productionPackDeps", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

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

  it("queries lore.github_installations for the pack repository's owner when fetching", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("github unreachable")),
    );

    const deps = productionPackDeps({ query } as unknown as Pool, {
      ...FLOOR_ENV,
      LORE_PACK_REPO: "Acme-Corp/lore-pack",
      GITHUB_APP_ID: "1",
      GITHUB_APP_PRIVATE_KEY: "not-a-key",
      GITHUB_APP_INSTALLATION_ID: "99",
    });

    await deps.fetch().catch(() => undefined);

    expect(
      query.mock.calls.map(([sql, params]) => [
        /github_installations/.test(sql),
        params,
      ]),
    ).toEqual([[true, ["Acme-Corp"]]]);
  });
});
