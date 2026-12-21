import { afterEach, describe, expect, it, vi } from "vitest";
import Hapi from "@hapi/hapi";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import {
  bearerScope,
  principalOf,
  registerBearerScope,
} from "./bearer-scope.js";

const ADMIN_ROW = {
  id: "t1",
  kind: "service",
  scopes: ["admin"],
  startedAt: new Date("2026-12-21T09:00:00.000Z"),
  expiresAt: new Date("2099-01-01T00:00:00.000Z"),
};
const GRANT_ROWS: Array<[string, unknown[]]> = [
  ["lore.oauth_exchanged", [{ subjectHash: "subject-hash" }]],
  ["audience IS NOT NULL", [ADMIN_ROW]],
];
const OWN_ROWS: Array<[string, unknown[]]> = [
  ["audience IS NULL", [ADMIN_ROW]],
];

describe("the token the people gateway got for a person", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("reaches a route of the people gateway's list and is known there as a people-gateway token", async () => {
    expect(await ask(GRANT_ROWS, "GET", "/api/repos")).toEqual({
      status: 200,
      body: { peopleGateway: true },
    });
  });

  it("is refused 403 on a route outside the list whatever scope its session carries, while the same session's own token is served", async () => {
    const [throughGateway, own] = await Promise.all([
      ask(GRANT_ROWS, "POST", "/api/onboard"),
      ask(OWN_ROWS, "POST", "/api/onboard"),
    ]);

    expect({ throughGateway: throughGateway.status, own }).toEqual({
      throughGateway: 403,
      own: { status: 200, body: { onboarded: true } },
    });
  });

  it("leaves every other token unmarked", async () => {
    expect(await ask(OWN_ROWS, "GET", "/api/repos")).toEqual({
      status: 200,
      body: { peopleGateway: false },
    });
  });
});

async function ask(
  answers: Array<[string, unknown[]]>,
  method: "GET" | "POST",
  url: string,
) {
  const res = await server(poolAnswering(answers)).inject({
    method,
    url,
    headers: { authorization: "Bearer some-token" },
  });

  return { status: res.statusCode, body: JSON.parse(res.payload) as unknown };
}

function server(pool: unknown): Hapi.Server {
  const s = Hapi.server();

  registerBearerScope(s, () => pool as never);
  s.route([
    {
      method: "GET",
      path: "/api/repos",
      options: bearerScope("read"),
      handler: (request) => ({
        peopleGateway: principalOf(request).peopleGateway === true,
      }),
    },
    {
      method: "POST",
      path: "/api/onboard",
      options: bearerScope("admin"),
      handler: () => ({ onboarded: true }),
    },
  ]);

  return s;
}

function poolAnswering(answers: Array<[string, unknown[]]>) {
  const pool = makePool();

  pool.query.mockImplementation(async (sql: string) => ({
    rows: answers.find(([part]) => sql.includes(part))?.[1] ?? [],
  }));

  return pool;
}
