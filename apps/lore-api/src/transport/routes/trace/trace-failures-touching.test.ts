import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { Pool } from "pg";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";

const originalEnv = { ...process.env };

const get = (url: string) =>
  buildServer(() => makePool() as never).inject({
    method: "GET",
    url,
    headers: AUTH,
  });

describe("GET /api/repos/:owner/:repo/trace/failures-touching", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    delete process.env.LORE_DGRAPH_HTTP;
    setPool(makePool() as unknown as Pool);
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    setPool(null as unknown as Pool);
  });

  it("returns 400 when no path names the source file", async () => {
    const res = await get("/api/repos/o/r/trace/failures-touching");

    expect(res.statusCode).toBe(400);
    expect(res.result).toEqual({ error: "path query param required" });
  });

  it("returns an empty list when no Dgraph client is configured", async () => {
    const res = await get(
      "/api/repos/o/r/trace/failures-touching?path=src/a.ts",
    );

    expect(res.result).toEqual({ failures: [] });
  });
});
