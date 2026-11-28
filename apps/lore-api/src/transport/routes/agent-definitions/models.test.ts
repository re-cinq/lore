import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Hapi from "@hapi/hapi";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { agentModelsRoute } from "./models.js";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };

const EAST_VERSION = {
  clusters: [
    {
      id: "east",
      models: {
        refreshedAt: "2026-11-28T09:00:00Z",
        vendors: [{ error: "", models: [{ id: "claude-haiku-4-5" }] }],
      },
    },
  ],
};

async function modelsFrom(
  version: () => Promise<unknown> | null,
): Promise<unknown> {
  const s = Hapi.server();

  registerBearerScope(s, () => makePool() as never);
  s.route(agentModelsRoute(version));
  const res = await s.inject({
    method: "GET",
    url: "/api/agent-definitions/models",
    headers: AUTH,
  });

  return JSON.parse(res.payload);
}

describe("GET /api/agent-definitions/models", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("answers claude-haiku-4-5 from east's catalog", async () => {
    expect(await modelsFrom(() => Promise.resolve(EAST_VERSION))).toEqual({
      verified: true,
      models: ["claude-haiku-4-5"],
      clusters: [
        { id: "east", refreshedAt: "2026-11-28T09:00:00Z", errors: [] },
      ],
    });
  });

  it("answers unverified and no models on a deployment given no floor", async () => {
    expect(await modelsFrom(() => null)).toEqual({
      verified: false,
      models: [],
      clusters: [],
    });
  });
});
