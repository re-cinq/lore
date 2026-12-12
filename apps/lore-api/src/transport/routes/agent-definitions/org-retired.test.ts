import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };

const REPLACED =
  "An organisation's agent defaults are no longer edited in the web UI or through this API. Change one in the organisation pack (LORE_PACK_REPO); an install with no pack runs the agents Lore ships.";

const call = (method: "PUT" | "DELETE") => {
  const pool = makePool();

  return buildServer(() => pool as never).inject({
    method,
    url: "/api/agent-definitions/fix-ci",
    headers: AUTH,
    payload: method === "PUT" ? { model: "claude-opus-4-8" } : undefined,
  });
};

describe("retired org agent-definition writes", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("answers 410 naming the organisation pack to PUT /api/agent-definitions/fix-ci", async () => {
    const res = await call("PUT");

    expect({ status: res.statusCode, body: res.result }).toEqual({
      status: 410,
      body: { error: REPLACED },
    });
  });

  it("answers 410 naming the organisation pack to DELETE /api/agent-definitions/fix-ci", async () => {
    const res = await call("DELETE");

    expect({ status: res.statusCode, body: res.result }).toEqual({
      status: 410,
      body: { error: REPLACED },
    });
  });
});
