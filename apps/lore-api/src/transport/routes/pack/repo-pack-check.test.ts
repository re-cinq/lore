import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Hapi from "@hapi/hapi";
import type { Pool } from "pg";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { repoPackCheckRoute, type RepoPackCheck } from "./repo-pack-check.js";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };
const POOL = {} as Pool;
const FAILED = {
  status: "failed" as const,
  refused: [{ path: ".lore/agents/reviewer.md", reason: "unknown key modle" }],
};

async function post(
  check: RepoPackCheck,
  payload: unknown,
  options: {
    pool?: Pool | null;
    headers?: Record<string, string>;
    tokens?: ReturnType<typeof makePool>;
  } = {},
) {
  const server = Hapi.server();

  registerBearerScope(server, () => (options.tokens ?? makePool()) as never);
  server.route(
    repoPackCheckRoute(
      () => (options.pool === undefined ? POOL : options.pool),
      check,
    ),
  );
  const res = await server.inject({
    method: "POST",
    url: "/api/repos/acme/widgets/pack/check",
    headers: options.headers ?? AUTH,
    payload: payload as object,
  });

  return { status: res.statusCode, body: JSON.parse(res.payload) };
}

describe("POST /api/repos/{owner}/{repo}/pack/check", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("checks pull request 7 of acme/widgets and answers the refused file with its reason", async () => {
    const asked: unknown[] = [];
    const check: RepoPackCheck = async (_pool, pull) => {
      asked.push(pull);

      return FAILED;
    };

    expect({ answer: await post(check, { pull_number: 7 }), asked }).toEqual({
      answer: { status: 200, body: FAILED },
      asked: [{ repo: "acme/widgets", pullNumber: 7 }],
    });
  });

  it.each([{}, { pull_number: "7" }, { pull_number: 0 }, { pull_number: 1.5 }])(
    "answers 400 and checks nothing for the body %j",
    async (payload) => {
      const asked: unknown[] = [];
      const check: RepoPackCheck = async (_pool, pull) => {
        asked.push(pull);

        return FAILED;
      };

      expect({ status: (await post(check, payload)).status, asked }).toEqual({
        status: 400,
        asked: [],
      });
    },
  );

  it("refuses a read-scoped token with 403 and checks nothing", async () => {
    const tokens = makePool();
    const asked: unknown[] = [];

    tokens.query.mockResolvedValue({ rows: [{ scopes: ["read"] }] });
    const answer = await post(
      async (_pool, pull) => {
        asked.push(pull);

        return FAILED;
      },
      { pull_number: 7 },
      { tokens, headers: { authorization: "Bearer db-read" } },
    );

    expect({ status: answer.status, asked }).toEqual({
      status: 403,
      asked: [],
    });
  });

  it("answers 401 without a token", async () => {
    const answer = await post(
      async () => FAILED,
      { pull_number: 7 },
      {
        headers: {},
      },
    );

    expect(answer.status).toBe(401);
  });

  it("answers 503 when the database is not configured", async () => {
    const answer = await post(
      async () => FAILED,
      { pull_number: 7 },
      {
        pool: null,
      },
    );

    expect(answer.status).toBe(503);
  });
});
