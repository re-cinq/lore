import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GATEWAY_OWN_SCOPES,
  gatewayOwnMayReach,
  isGatewayOwnToken,
} from "./gateway-own-token.js";

describe("the gateway's own token kind", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("recognises only the configured LORE_GATEWAY_TOKEN, and nothing while none is configured", () => {
    vi.stubEnv("LORE_GATEWAY_TOKEN", "gateway-secret");

    expect([
      isGatewayOwnToken("gateway-secret"),
      isGatewayOwnToken("gateway-secre"),
      isGatewayOwnToken("gateway-secretx"),
    ]).toEqual([true, false, false]);

    vi.stubEnv("LORE_GATEWAY_TOKEN", "");

    expect(isGatewayOwnToken("")).toBe(false);
  });

  it("reaches the catalogue read and the version report only, by method and exact path", () => {
    expect([
      gatewayOwnMayReach("get", "/api/skill-definitions"),
      gatewayOwnMayReach("get", "/api/skill-definitions/{name}"),
      gatewayOwnMayReach("POST", "/api/service-versions"),
      gatewayOwnMayReach("POST", "/api/skill-definitions"),
      gatewayOwnMayReach("PUT", "/api/skill-definitions/{name}"),
      gatewayOwnMayReach("GET", "/api/service-versions"),
      gatewayOwnMayReach("GET", "/api/versions"),
      gatewayOwnMayReach("POST", "/api/context"),
    ]).toEqual([true, true, true, false, false, false, false, false]);
  });

  it("holds read and write and no admin scope", () => {
    expect(GATEWAY_OWN_SCOPES).toEqual(["read", "write"]);
  });
});
