import { describe, expect, it } from "vitest";
import {
  gatewayMayReach,
  gatewayRoutes,
  gatewayScopesOf,
} from "./gateway-principal.js";

describe("gateway principal scopes", () => {
  it("keeps context:read and context:write and drops every other scope word", () => {
    expect(
      gatewayScopesOf("context:read admin write task context:write webhook"),
    ).toEqual(["read", "write"]);
    expect(gatewayScopesOf("admin write read")).toEqual([]);
  });

  it("reaches only the context, memory and graph routes", () => {
    expect(gatewayMayReach("GET", "/api/context")).toBe(true);
    expect(gatewayMayReach("GET", "/api/tokens")).toBe(false);
  });

  it("allows a listed route by its method only, so a read of a path allows no write of it", () => {
    expect({
      readTickets: gatewayMayReach(
        "get",
        "/api/repos/{owner}/{repo}/tickets/search",
      ),
      writeTickets: gatewayMayReach(
        "POST",
        "/api/repos/{owner}/{repo}/tickets/search",
      ),
      readRun: gatewayMayReach("GET", "/api/assembly-runs/{id}"),
      deleteRun: gatewayMayReach("DELETE", "/api/assembly-runs/{id}"),
      readExplain: gatewayMayReach("GET", "/api/repos/{owner}/{repo}/explain"),
      deleteMemory: gatewayMayReach("DELETE", "/api/memory"),
    }).toEqual({
      readTickets: true,
      writeTickets: false,
      readRun: true,
      deleteRun: false,
      readExplain: false,
      deleteMemory: false,
    });
  });

  it("lists no organisation-wide, admin or task-scope route among those a gateway token reaches", () => {
    const refused = [
      "GET /api/repos",
      "GET /api/analytics",
      "GET /api/usage",
      "GET /api/agent-stats",
      "POST /api/onboard",
      "GET /api/versions",
      "POST /api/assembly-runs/{id}/nodes/{node}/run",
      "POST /api/ingest",
    ];

    expect(refused.filter((route) => gatewayRoutes().includes(route))).toEqual(
      [],
    );
  });
});
