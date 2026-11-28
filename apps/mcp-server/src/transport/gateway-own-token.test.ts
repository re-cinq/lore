import { afterEach, describe, expect, it, vi } from "vitest";
import { asGatewayItself, gatewayApiToken } from "./gateway-own-token.js";

describe("gatewayApiToken", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is LORE_GATEWAY_TOKEN for a call the gateway makes as itself", () => {
    vi.stubEnv("LORE_GATEWAY_TOKEN", "own");
    vi.stubEnv("LORE_INGEST_TOKEN", "shared");

    expect(asGatewayItself(() => gatewayApiToken())).toBe("own");
  });

  it("stays LORE_GATEWAY_TOKEN across what the gateway's own call awaits", async () => {
    vi.stubEnv("LORE_GATEWAY_TOKEN", "own");
    vi.stubEnv("LORE_INGEST_TOKEN", "shared");

    expect(
      await asGatewayItself(async () => {
        await Promise.resolve();

        return gatewayApiToken();
      }),
    ).toBe("own");
  });

  it("is the shared token for the gateway's own call while LORE_GATEWAY_TOKEN is unset or empty", () => {
    vi.stubEnv("LORE_GATEWAY_TOKEN", "");
    vi.stubEnv("LORE_INGEST_TOKEN", "shared");

    expect(asGatewayItself(() => gatewayApiToken())).toBe("shared");
  });

  it("is never LORE_GATEWAY_TOKEN outside the gateway's own calls", () => {
    vi.stubEnv("LORE_GATEWAY_TOKEN", "own");
    vi.stubEnv("LORE_INGEST_TOKEN", "");

    expect(gatewayApiToken()).toBe("");
  });
});
