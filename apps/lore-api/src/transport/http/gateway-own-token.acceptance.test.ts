import type { RequestRoute } from "@hapi/hapi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import {
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../app/build-server.js";

const originalEnv = { ...process.env };

const GATEWAY_TOKEN = "gateway-own-secret-token-value";
const INGEST_TOKEN = "ingest-secret-token-value";
const STATION_TOKEN = "station-secret-token-value";
const PLAN_ID = "0f3c2a2e-6b1a-4c5e-9d2f-1a2b3c4d5e6f";

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

interface RouteProbe {
  url: string;
  payload?: object;
}

const GATEWAY_OWN_ALLOWLIST: Record<string, string> = {
  "GET /api/skill-definitions": "read",
  "GET /api/skill-definitions/{name}": "read",
  "POST /api/service-versions": "write",
};

const ALLOWED_PROBES: Record<string, RouteProbe> = {
  "GET /api/skill-definitions": { url: "/api/skill-definitions" },
  "GET /api/skill-definitions/{name}": {
    url: "/api/skill-definitions/tdd-loop",
  },
  "POST /api/service-versions": {
    url: "/api/service-versions",
    payload: { service: "lore-mcp", build: "abc1234", packages: {} },
  },
};

describe("the gateway's own token: authentication and route allowlist", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_GATEWAY_TOKEN = GATEWAY_TOKEN;
    process.env.LORE_INGEST_TOKEN = INGEST_TOKEN;
    process.env.LORE_STATION_TOKEN = STATION_TOKEN;
    delete process.env.LORE_PACK_REPO;
  });

  afterEach(() => {
    setPool(null as never);
    process.env = { ...originalEnv };
  });

  it("authenticates LORE_GATEWAY_TOKEN as a token kind of its own without LORE_INGEST_TOKEN or a database row, and rejects missing, wrong, or prefix tokens with 401", async () => {
    const { call, sqlCalls } = createLoreServer();
    const statusFor = async (token?: string) =>
      (await call("GET", "/api/skill-definitions", token)).statusCode;

    delete process.env.LORE_INGEST_TOKEN;

    expect({
      accepted: await statusFor(GATEWAY_TOKEN),
      tokenTableLookups: sqlCalls.filter((sql) =>
        sql.includes("pipeline.api_tokens"),
      ),
      extended: await statusFor(`${GATEWAY_TOKEN}x`),
      prefix: await statusFor(GATEWAY_TOKEN.slice(0, -1)),
      anonymous: await statusFor(),
    }).toEqual({
      accepted: 200,
      tokenTableLookups: [],
      extended: 401,
      prefix: 401,
      anonymous: 401,
    });

    delete process.env.LORE_GATEWAY_TOKEN;

    expect(await statusFor(GATEWAY_TOKEN)).toBe(401);
  });

  it("accepts LORE_GATEWAY_TOKEN on the catalogue read and the version report, each with the scope that route declares", async () => {
    const { server, call } = createLoreServer();
    const declared = Object.fromEntries(
      server
        .table()
        .filter((route) => routeKey(route) in GATEWAY_OWN_ALLOWLIST)
        .map((route) => [routeKey(route), declaredScopeOf(route)]),
    );
    const statuses: Record<string, number> = {};

    for (const [key, probe] of Object.entries(ALLOWED_PROBES)) {
      const method = key.split(" ")[0] as HttpMethod;

      statuses[key] = (
        await call(method, probe.url, GATEWAY_TOKEN, probe.payload)
      ).statusCode;
    }

    expect({ declared, statuses }).toEqual({
      declared: GATEWAY_OWN_ALLOWLIST,
      statuses: {
        "GET /api/skill-definitions": 200,
        "GET /api/skill-definitions/{name}": 404,
        "POST /api/service-versions": 200,
      },
    });
  });

  it("refuses LORE_GATEWAY_TOKEN with 403 on every other bearer-guarded route, writing nothing", async () => {
    const { server, call, sqlCalls } = createLoreServer();
    const outside = server
      .table()
      .filter(
        (route) =>
          Boolean(route.settings.auth?.strategies?.includes("bearer-scope")) &&
          !(routeKey(route) in GATEWAY_OWN_ALLOWLIST),
      );
    const answers: Array<{ route: string; statusCode: number }> = [];

    for (const [probe, route] of outside.entries()) {
      vi.setSystemTime(Date.now() + (probe % 100 === 99 ? 120_000 : 0));
      const { statusCode } = await call(
        methodFor(route),
        concretePath(route.path),
        GATEWAY_TOKEN,
      );

      answers.push({ route: routeKey(route), statusCode });
    }

    expect({
      probed: outside.length > 100,
      answeredOtherThan403: answers.filter(
        (answer) => answer.statusCode !== 403,
      ),
      mutations: sqlCalls.filter((sql) =>
        /\b(INSERT|UPDATE|DELETE)\b/i.test(sql),
      ),
    }).toEqual({ probed: true, answeredOtherThan403: [], mutations: [] });
  });

  it("records no use of the shared token when LORE_GATEWAY_TOKEN is presented", async () => {
    const { call, sqlCalls } = createLoreServer();

    await call("GET", "/api/skill-definitions", GATEWAY_TOKEN);
    const afterGateway = sqlCalls.filter(isSharedTokenUse).length;

    await call("GET", "/api/skill-definitions", INGEST_TOKEN);
    const afterShared = sqlCalls.filter(isSharedTokenUse).length;

    expect({ afterGateway, afterShared }).toEqual({
      afterGateway: 0,
      afterShared: 1,
    });
  });
});

function isSharedTokenUse(sql: string): boolean {
  return sql.includes("INSERT INTO lore.shared_token_uses");
}

function declaredScopeOf(route: RequestRoute): string | undefined {
  const plugins = route.settings.plugins as Record<
    string,
    { scope?: string } | undefined
  >;

  return plugins["bearer-scope"]?.scope;
}

function methodFor(route: RequestRoute): HttpMethod {
  const upper = route.method.toUpperCase();

  return upper === "*" ? "PATCH" : (upper as HttpMethod);
}

function concretePath(routePath: string): string {
  return routePath
    .replace("{owner}", "acme")
    .replace("{repo}", "app")
    .replace("{planId}", PLAN_ID)
    .replace("{id}", PLAN_ID)
    .replace("{number}", "1")
    .replace("{job_id}", "101")
    .replace("{issue}", "1")
    .replace("{item_id}", "item-1")
    .replace("{week}", "2026-W47")
    .replace("{key}", "implementation")
    .replace("{name?}", "coder")
    .replace("{name}", "coder")
    .replace("{node}", "coder")
    .replace("{visitId}", "v1")
    .replace("{hash}", `sha256-${"a".repeat(64)}`)
    .replace("{kind}", "specs")
    .replace("{artifact*}", "index.js");
}

function routeKey(route: RequestRoute): string {
  return `${route.method.toUpperCase()} ${route.path}`;
}

function createLoreServer() {
  const pool = makePool();
  const sqlCalls: string[] = [];

  pool.query.mockImplementation((rawSql: string) => {
    sqlCalls.push(String(rawSql));

    return Promise.resolve({ rows: [] });
  });
  Object.assign(pool, {
    connect: async () => ({ query: pool.query, release: () => undefined }),
  });
  setPool(pool as never);

  const server = buildServer(() => pool as never);

  return {
    server,
    sqlCalls,
    call: (method: HttpMethod, url: string, token?: string, payload?: object) =>
      server.inject({
        method,
        url,
        payload,
        headers: token ? { authorization: `Bearer ${token}` } : undefined,
      }),
  };
}
