import { describe, expect, it } from "vitest";
import { gatewayMayReach, gatewayScopesOf } from "./gateway-principal.js";

describe("gateway principal scopes", () => {
  it("keeps context:read and context:write and drops every other scope word", () => {
    expect(
      gatewayScopesOf("context:read admin write task context:write webhook"),
    ).toEqual(["read", "write"]);
    expect(gatewayScopesOf("admin write read")).toEqual([]);
  });

  it("reaches only the context, memory and graph routes", () => {
    expect(gatewayMayReach("/api/context")).toBe(true);
    expect(gatewayMayReach("/api/tokens")).toBe(false);
  });
});
