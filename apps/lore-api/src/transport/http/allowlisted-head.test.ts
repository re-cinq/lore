import Hapi from "@hapi/hapi";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { bearerScope, registerBearerScope } from "./bearer-scope.js";

const ORIGINAL_ENV = { ...process.env };
const STATIONS = "stations-token";
const GATEWAY = "gateway-own-token";

function lore() {
  const server = Hapi.server();

  registerBearerScope(server, () => makePool() as never);
  server.route(
    ["/api/versions", "/api/skill-definitions"].map((path) => ({
      method: "GET",
      path,
      options: bearerScope("read"),
      handler: () => ({ ok: true }),
    })),
  );

  return async (method: string, url: string, token: string) =>
    (
      await server.inject({
        method,
        url,
        headers: { authorization: `Bearer ${token}` },
      })
    ).statusCode;
}

describe("a HEAD of an allowlisted GET route", () => {
  beforeEach(() => {
    process.env.LORE_STATION_TOKEN = STATIONS;
    process.env.LORE_GATEWAY_TOKEN = GATEWAY;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("answers the stations token's HEAD of GET /api/versions as its GET, and still refuses it the route off its list", async () => {
    const call = lore();

    expect([
      await call("GET", "/api/versions", STATIONS),
      await call("HEAD", "/api/versions", STATIONS),
      await call("HEAD", "/api/skill-definitions", STATIONS),
    ]).toEqual([200, 200, 403]);
  });

  it("answers the gateway's own token's HEAD of GET /api/skill-definitions as its GET, and still refuses it the route off its list", async () => {
    const call = lore();

    expect([
      await call("GET", "/api/skill-definitions", GATEWAY),
      await call("HEAD", "/api/skill-definitions", GATEWAY),
      await call("HEAD", "/api/versions", GATEWAY),
    ]).toEqual([200, 200, 403]);
  });
});
