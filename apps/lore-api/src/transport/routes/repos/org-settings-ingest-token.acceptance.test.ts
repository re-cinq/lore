import { createHash } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };
const STORED_INGEST_TOKEN = "stored-ingest-token-secret";
const WRITE_SERVICE_TOKEN = "write-service-token";

describe("org settings & auth drop shared ingest_token setting (FR-402, FR-403, FR-405)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("omits ingest_token from GET /api/settings while returning other settings", async () => {
    const pool = poolWithSettings([
      { key: "api_url", value: "https://lore.example.com" },
      { key: "ingest_token", value: STORED_INGEST_TOKEN },
      { key: "session_length_hours", value: "168" },
    ]);

    const res = await injectSettings(pool, "GET");

    expect({
      statusCode: res.statusCode,
      result: res.result,
    }).toEqual({
      statusCode: 200,
      result: {
        settings: [
          { key: "api_url", value: "https://lore.example.com" },
          { key: "session_length_hours", value: "168" },
        ],
        repo_count: 2,
        pack_sync: null,
      },
    });
  });

  it("refuses PUT /api/settings when the body carries ingest_token and writes nothing", async () => {
    const pool = makePool();
    const res = await injectSettings(pool, "PUT", {
      entries: [{ key: "ingest_token", value: "new-secret" }],
    });

    expect({
      statusCode: res.statusCode,
      writes: pool.query.mock.calls.length,
    }).toEqual({
      statusCode: 400,
      writes: 0,
    });
  });

  it("refuses PUT /api/settings atomically when ingest_token is sent alongside another writable key or with a blank value", async () => {
    const pool = makePool();
    const res = await injectSettings(pool, "PUT", {
      entries: [
        { key: "api_url", value: "https://lore.example.com" },
        { key: "ingest_token", value: "" },
      ],
    });

    expect({
      statusCode: res.statusCode,
      writes: pool.query.mock.calls.length,
    }).toEqual({
      statusCode: 400,
      writes: 0,
    });
  });

  it("accepts the shared admin token only from LORE_INGEST_TOKEN and never from a stored ingest_token setting", async () => {
    const pool = poolWithSettings([
      { key: "ingest_token", value: STORED_INGEST_TOKEN },
    ]);
    const storedRes = await injectSettingsWithBearer(pool, STORED_INGEST_TOKEN);
    const envRes = await injectSettingsWithBearer(pool, LEGACY_TOKEN);

    delete process.env.LORE_INGEST_TOKEN;
    const unsetEnvStoredRes = await injectSettingsWithBearer(
      pool,
      STORED_INGEST_TOKEN,
    );

    expect({
      storedWhileEnvSet: storedRes.statusCode,
      envToken: envRes.statusCode,
      storedWhileEnvUnset: unsetEnvStoredRes.statusCode,
    }).toEqual({
      storedWhileEnvSet: 401,
      envToken: 200,
      storedWhileEnvUnset: 401,
    });
  });

  it("refuses GET and PUT /api/settings with 401 for a caller with no credential, a made-up one or the stored ingest_token, and writes nothing", async () => {
    const pool = poolWithSettings([
      { key: "ingest_token", value: STORED_INGEST_TOKEN },
    ]);
    const body = { entries: [{ key: "api_url", value: "https://evil" }] };
    const server = buildServer(() => pool as never);
    const statuses = await Promise.all(
      [undefined, "made-up-token", STORED_INGEST_TOKEN].flatMap((bearer) =>
        (["GET", "PUT"] as const).map(async (method) => {
          const res = await server.inject({
            method,
            url: "/api/settings",
            headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
            ...(method === "PUT" ? { payload: JSON.stringify(body) } : {}),
          });

          return res.statusCode;
        }),
      ),
    );

    expect({ statuses, writes: settingsWrites(pool) }).toEqual({
      statuses: [401, 401, 401, 401, 401, 401],
      writes: [],
    });
  });

  it("refuses GET and PUT /api/settings with 403 for a write-scoped token that is not admin, and writes nothing", async () => {
    const pool = poolWithSettings(
      [{ key: "ingest_token", value: STORED_INGEST_TOKEN }],
      { [sha256Hex(WRITE_SERVICE_TOKEN)]: serviceTokenRow(["write"]) },
    );
    const server = buildServer(() => pool as never);
    const headers = { authorization: `Bearer ${WRITE_SERVICE_TOKEN}` };
    const read = await server.inject({
      method: "GET",
      url: "/api/settings",
      headers,
    });
    const write = await server.inject({
      method: "PUT",
      url: "/api/settings",
      headers,
      payload: JSON.stringify({
        entries: [{ key: "api_url", value: "https://evil" }],
      }),
    });

    expect({
      statuses: [read.statusCode, write.statusCode],
      leaked: String(read.payload).includes(STORED_INGEST_TOKEN),
      writes: settingsWrites(pool),
    }).toEqual({ statuses: [403, 403], leaked: false, writes: [] });
  });

  it.each([
    ["no entries", {}],
    ["entries that is not an array", { entries: "ingest_token=x" }],
    ["an empty entries list", { entries: [] }],
    ["an entry with an empty key", { entries: [{ key: "", value: "x" }] }],
    [
      "an entry whose value is not a string",
      { entries: [{ key: "api_url", value: 42 }] },
    ],
    [
      "ingest_token in another case",
      { entries: [{ key: "INGEST_TOKEN", value: "x" }] },
    ],
    [
      "ingest_token padded with spaces",
      { entries: [{ key: " ingest_token ", value: "x" }] },
    ],
  ])(
    "refuses PUT /api/settings with 400 for a body with %s and writes nothing",
    async (_label, payload) => {
      const pool = makePool();
      const res = await injectSettings(pool, "PUT", payload);

      expect({
        statusCode: res.statusCode,
        writes: settingsWrites(pool),
      }).toEqual({ statusCode: 400, writes: [] });
    },
  );

  it("answers GET /api/settings with a server error, never a 200, when the settings read fails", async () => {
    const pool = makePool();

    pool.query.mockRejectedValue(new Error("connection reset"));
    const res = await injectSettings(pool, "GET");

    expect(res.statusCode).toBeGreaterThanOrEqual(500);
  });

  it("refuses PUT /api/settings with 503 when there is no database", async () => {
    const res = await buildServer(() => null).inject({
      method: "PUT",
      url: "/api/settings",
      headers: AUTH,
      payload: JSON.stringify({
        entries: [{ key: "api_url", value: "https://x" }],
      }),
    });

    expect(res.statusCode).toBe(503);
  });
});

function poolWithSettings(
  rows: Array<{ key: string; value: string }>,
  tokens: Record<string, Record<string, unknown>> = {},
) {
  const pool = makePool();

  pool.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("UPDATE pipeline.api_tokens")) {
      return { rows: tokenRows(tokens, params) };
    }

    return { rows: settingsRows(sql, rows) };
  });

  return pool;
}

function tokenRows(
  tokens: Record<string, Record<string, unknown>>,
  params: unknown[],
): Array<Record<string, unknown>> {
  const found = tokens[String(params[0])];

  return found ? [found] : [];
}

function settingsRows(
  sql: string,
  rows: Array<{ key: string; value: string }>,
): unknown[] {
  if (sql.includes("INSERT INTO lore.settings")) {
    return [];
  }

  if (sql.includes("lore.settings")) {
    return rows;
  }

  return sql.includes("lore.repos") ? [{ count: 2 }] : [];
}

function injectSettings(
  pool: ReturnType<typeof makePool>,
  method: string,
  payload?: unknown,
) {
  return buildServer(() => pool as never).inject({
    method,
    url: "/api/settings",
    headers: AUTH,
    ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
  });
}

function injectSettingsWithBearer(
  pool: ReturnType<typeof makePool>,
  bearer: string,
) {
  return buildServer(() => pool as never).inject({
    method: "GET",
    url: "/api/settings",
    headers: { authorization: `Bearer ${bearer}` },
  });
}

function settingsWrites(pool: ReturnType<typeof makePool>): unknown[] {
  return pool.query.mock.calls.filter(([sql]) =>
    /(INSERT INTO|UPDATE|DELETE FROM) lore\.settings/.test(String(sql)),
  );
}

function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function serviceTokenRow(scopes: string[]): Record<string, unknown> {
  return {
    scopes,
    kind: "service",
    login: null,
    displayName: null,
    avatarUrl: null,
    repos: [],
    startedAt: null,
    expiresAt: null,
  };
}
