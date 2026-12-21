import { describe, expect, it } from "vitest";
import { gatewayRoutes } from "./gateway-routes.js";
import {
  peopleGatewayMayAskMemory,
  peopleGatewayMayReach,
  peopleGatewayRoutes,
} from "./people-gateway-routes.js";

describe("the routes a person's people-gateway token may reach", () => {
  it("are an agent visit's routes without the episode write, and beside them the repository list, the versions, a repository's plans and the making of a plan", () => {
    const visit = gatewayRoutes();

    expect({
      added: peopleGatewayRoutes().filter((route) => !visit.includes(route)),
      left: visit.filter((route) => !peopleGatewayRoutes().includes(route)),
    }).toEqual({
      added: [
        "GET /api/repos",
        "GET /api/versions",
        "GET /api/repos/{owner}/{repo}/plans",
        "POST /api/plans",
        "POST /api/plans/{id}/story",
        "POST /api/repos/{owner}/{repo}/plans/{id}/drafting",
        "POST /api/repos/{owner}/{repo}/plans/{id}/refine-all",
        "POST /api/repos/{owner}/{repo}/plans/{id}/prototype",
        "POST /api/repos/{owner}/{repo}/plans/{id}/validate",
        "POST /api/repos/{owner}/{repo}/plans/{id}/approve",
        "POST /api/repos/{owner}/{repo}/plans/{id}/reopen",
      ],
      left: ["POST /api/episode"],
    });
  });

  it("reach reading and the plan, by method and exact path, and no onboarding, ingest, retry, token or analytics route", () => {
    expect({
      reached: [
        peopleGatewayMayReach("get", "/api/repos"),
        peopleGatewayMayReach("GET", "/api/plans/{id}/agent-view"),
        peopleGatewayMayReach("POST", "/api/plans/{planId}/agent-edits"),
        peopleGatewayMayReach("GET", "/api/assembly-runs/{id}"),
      ],
      refused: [
        peopleGatewayMayReach("POST", "/api/repos"),
        peopleGatewayMayReach("POST", "/api/onboard"),
        peopleGatewayMayReach("POST", "/api/ingest"),
        peopleGatewayMayReach("POST", "/api/episode"),
        peopleGatewayMayReach("POST", "/api/tokens"),
        peopleGatewayMayReach("GET", "/api/analytics"),
        peopleGatewayMayReach("POST", "/api/assembly-runs/{id}/cancel"),
        peopleGatewayMayReach("DELETE", "/api/repos/{owner}/{repo}/plans/{id}"),
        peopleGatewayMayReach("POST", "/api/plans/{planId}/approve"),
        peopleGatewayMayReach(
          "POST",
          "/api/repos/{owner}/{repo}/plans/{id}/spec-work",
        ),
        peopleGatewayMayReach(
          "POST",
          "/api/repos/{owner}/{repo}/plans/{id}/collab-token",
        ),
      ],
    }).toEqual({
      reached: [true, true, true, true],
      refused: [
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
      ],
    });
  });

  it("ask the memory route to read, search and list, and never to write or delete", () => {
    expect(
      ["read", "search", "list", "write", "delete", undefined, 7].map(
        peopleGatewayMayAskMemory,
      ),
    ).toEqual([true, true, true, false, false, false, false]);
  });
});
