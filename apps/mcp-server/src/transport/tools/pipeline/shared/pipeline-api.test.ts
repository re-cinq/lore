import { afterEach, describe, expect, it, vi } from "vitest";
import { setApiTokenSource } from "@re-cinq/lore-server-core/proxy.js";
import { resolveApiCredentials } from "./pipeline-api.js";

describe("resolveApiCredentials", () => {
  afterEach(() => {
    setApiTokenSource(null);
    vi.unstubAllEnvs();
  });

  it("takes the token from the API token source, not LORE_INGEST_TOKEN", async () => {
    vi.stubEnv("LORE_API_URL", "http://lore.test");
    vi.stubEnv("LORE_INGEST_TOKEN", "legacy");
    setApiTokenSource(() => "session-token");

    await expect(resolveApiCredentials()).resolves.toEqual({
      apiUrl: "http://lore.test",
      token: "session-token",
    });
  });
});
