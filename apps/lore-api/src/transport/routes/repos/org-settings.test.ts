import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const fakeSettings = { record: vi.fn(), rawSettings: vi.fn() };

vi.mock("../../../outbound/project-boot.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../outbound/project-boot.js")
  >()),
  projectFor: vi.fn(async () => ({ settings: fakeSettings })),
}));

import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };

describe("org settings + repo sessions", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  function call(
    method: string,
    url: string,
    payload?: unknown,
    pool: unknown = makePool(),
  ) {
    return buildServer(() => pool as never).inject({
      method,
      url,
      headers: AUTH,
      ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
    });
  }

  describe("GET /api/settings", () => {
    it("returns 503 when pool is null", async () => {
      expect(
        (await call("GET", "/api/settings", undefined, null)).statusCode,
      ).toBe(503);
    });

    it("returns the org settings and the repo count", async () => {
      const pool = makePool();

      pool.query
        .mockResolvedValueOnce({
          rows: [{ key: "api_url", value: "https://x" }],
        })
        .mockResolvedValueOnce({ rows: [{ count: 8 }] });

      expect(
        (await call("GET", "/api/settings", undefined, pool)).result,
      ).toEqual({
        settings: [{ key: "api_url", value: "https://x" }],
        repo_count: 8,
        pack_sync: null,
      });
    });

    it("omits a stored ingest_token row from the settings it returns", async () => {
      const pool = makePool();

      pool.query
        .mockResolvedValueOnce({
          rows: [
            { key: "api_url", value: "https://x" },
            { key: "ingest_token", value: "secret" },
          ],
        })
        .mockResolvedValueOnce({ rows: [{ count: 1 }] });

      expect(
        (await call("GET", "/api/settings", undefined, pool)).result,
      ).toMatchObject({ settings: [{ key: "api_url", value: "https://x" }] });
    });

    it("returns the pack.sync state parsed beside the settings rows", async () => {
      const pool = makePool();
      const packSync = {
        repo: "acme/lore-pack",
        ref: "main",
        commit: "9a7b72d96c4cbaadf77c7bcdc9f885dfb099c36d",
        applied_at: "2026-11-17T10:00:00.000Z",
        agent_count: 2,
        line_count: 1,
        extra_count: 0,
        refused_files: [
          { path: "merge/pipeline.yaml", reason: "names a shipped line" },
        ],
        agents: ["acme-triage"],
        pipelines: ["acme-release"],
        error: null,
        error_at: null,
      };

      pool.query
        .mockResolvedValueOnce({
          rows: [{ key: "pack.sync", value: JSON.stringify(packSync) }],
        })
        .mockResolvedValueOnce({ rows: [{ count: 1 }] });

      expect(
        (await call("GET", "/api/settings", undefined, pool)).result,
      ).toMatchObject({ pack_sync: packSync });
    });
  });

  describe("PUT /api/settings", () => {
    it("upserts each entry by key", async () => {
      const pool = makePool();

      pool.query.mockResolvedValue({ rows: [] });
      const res = await call(
        "PUT",
        "/api/settings",
        { entries: [{ key: "api_url", value: "https://x" }] },
        pool,
      );

      expect(res.statusCode).toBe(200);
      expect(pool.query.mock.calls[0][0]).toContain("ON CONFLICT (key)");
      expect(pool.query.mock.calls[0][1]).toEqual(["api_url", "https://x"]);
    });

    it("writes nothing for a blank value rather than erasing the setting", async () => {
      const pool = makePool();

      pool.query.mockResolvedValue({ rows: [] });
      await call(
        "PUT",
        "/api/settings",
        { entries: [{ key: "api_url", value: "   " }] },
        pool,
      );

      expect(pool.query).not.toHaveBeenCalled();
    });

    it("stores a slack_users map of GitHub logins to Slack user ids", async () => {
      const pool = makePool();

      pool.query.mockResolvedValue({ rows: [] });
      const value = JSON.stringify({ loredanamoanga: "U02LORE" });
      const res = await call(
        "PUT",
        "/api/settings",
        { entries: [{ key: "slack_users", value }] },
        pool,
      );

      expect({
        status: res.statusCode,
        params: pool.query.mock.calls[0][1],
      }).toEqual({
        status: 200,
        params: ["slack_users", value],
      });
    });

    it("refuses a slack_users value that maps a login to something other than a Slack user id", async () => {
      const pool = makePool();
      const res = await call(
        "PUT",
        "/api/settings",
        { entries: [{ key: "slack_users", value: '{"gedaiu":"bogdan"}' }] },
        pool,
      );

      expect({
        status: res.statusCode,
        writes: pool.query.mock.calls.length,
      }).toEqual({
        status: 400,
        writes: 0,
      });
    });

    it("stores context_llm_provider vertex and context_llm_model gemini-4-hydrogen", async () => {
      const pool = makePool();

      pool.query.mockResolvedValue({ rows: [] });
      const res = await call(
        "PUT",
        "/api/settings",
        {
          entries: [
            { key: "context_llm_provider", value: "vertex" },
            { key: "context_llm_model", value: "gemini-4-hydrogen" },
          ],
        },
        pool,
      );

      expect({
        status: res.statusCode,
        params: pool.query.mock.calls.map(([, params]) => params),
      }).toEqual({
        status: 200,
        params: [
          ["context_llm_provider", "vertex"],
          ["context_llm_model", "gemini-4-hydrogen"],
        ],
      });
    });

    it("stores session_length_hours 168", async () => {
      const pool = makePool();

      pool.query.mockResolvedValue({ rows: [] });
      const res = await call(
        "PUT",
        "/api/settings",
        { entries: [{ key: "session_length_hours", value: "168" }] },
        pool,
      );

      expect({
        status: res.statusCode,
        params: pool.query.mock.calls[0][1],
      }).toEqual({
        status: 200,
        params: ["session_length_hours", "168"],
      });
    });

    it("refuses session_length_hours 5 and writes nothing", async () => {
      const pool = makePool();
      const res = await call(
        "PUT",
        "/api/settings",
        { entries: [{ key: "session_length_hours", value: "5" }] },
        pool,
      );

      expect({
        status: res.statusCode,
        body: res.result,
        writes: pool.query.mock.calls.length,
      }).toEqual({
        status: 400,
        body: { error: "session_length_hours must be 8, 24, 168 or 720" },
        writes: 0,
      });
    });

    it("refuses a context_llm_provider of ollama and writes nothing", async () => {
      const pool = makePool();
      const res = await call(
        "PUT",
        "/api/settings",
        { entries: [{ key: "context_llm_provider", value: "ollama" }] },
        pool,
      );

      expect({
        status: res.statusCode,
        writes: pool.query.mock.calls.length,
      }).toEqual({ status: 400, writes: 0 });
    });

    it("refuses an ingest_token entry and writes nothing", async () => {
      const pool = makePool();
      const res = await call(
        "PUT",
        "/api/settings",
        { entries: [{ key: "ingest_token", value: "secret" }] },
        pool,
      );

      expect({
        status: res.statusCode,
        writes: pool.query.mock.calls.length,
      }).toEqual({ status: 400, writes: 0 });
    });

    it("refuses an unknown key", async () => {
      const pool = makePool();
      const res = await call(
        "PUT",
        "/api/settings",
        { entries: [{ key: "not_a_setting", value: "x" }] },
        pool,
      );

      expect({
        status: res.statusCode,
        writes: pool.query.mock.calls.length,
      }).toEqual({ status: 400, writes: 0 });
    });
  });

  describe("GET /api/repos/{owner}/{repo}/sessions", () => {
    it("returns 3 developers and the last session stamp of re-cinq/lore", async () => {
      const pool = makePool();

      pool.query.mockResolvedValue({
        rows: [{ developers: 3, last_at: new Date("2026-08-01T09:00:00Z") }],
      });
      const res = await call(
        "GET",
        "/api/repos/re-cinq/lore/sessions",
        undefined,
        pool,
      );

      expect({
        result: res.result,
        params: pool.query.mock.calls[0][1],
      }).toEqual({
        result: { devs: 3, last: "2026-08-01T09:00:00.000Z" },
        params: ["re-cinq/lore"],
      });
    });

    it("answers zero developers rather than failing when nothing has run", async () => {
      const pool = makePool();

      pool.query.mockResolvedValue({ rows: [] });

      expect(
        (await call("GET", "/api/repos/re-cinq/lore/sessions", undefined, pool))
          .result,
      ).toEqual({ devs: 0, last: null });
    });
  });
});
