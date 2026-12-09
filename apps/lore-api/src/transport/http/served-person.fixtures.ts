// A small lore-api with the bearer strategy and the person-request guard registered, a signed-in person (ada) with a stored GitHub token, and the legacy service token: what a test drives a handler through to see whose GitHub credentials it takes.

import { randomBytes } from "node:crypto";
import Hapi, { type ServerRoute } from "@hapi/hapi";
import type { Pool } from "pg";
import { afterEach, beforeEach } from "vitest";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { LEGACY_TOKEN } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { setAppClientWriteGuard } from "@re-cinq/lore-shared/project/lib/app-client-guard.js";
import { encryptTokenPair } from "../../work/auth/token-cipher.js";
import { bearerScope, registerBearerScope } from "./bearer-scope.js";
import { registerPersonAppClientGuard } from "./person-request-context.js";

export const PERSON_GITHUB_TOKEN = "ghu_ada_access";

const TOKEN_KEY = randomBytes(32).toString("base64");
const ORIGINAL_ENV = { ...process.env };

const CALLERS = {
  person: "ada-session",
  service: LEGACY_TOKEN,
} as const;

export type Caller = keyof typeof CALLERS;

/** Sets the environment the person's stored token is read under, and restores it after each test. */
export function useServedPersonEnv(): void {
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = TOKEN_KEY;
    process.env.GITHUB_APP_CLIENT_ID = "Iv1.testclient";
    process.env.GITHUB_APP_CLIENT_SECRET = "app-client-secret";
  });

  afterEach(() => {
    setAppClientWriteGuard(null);
    setPool(null as never);
    process.env = { ...ORIGINAL_ENV };
  });
}

/** The routes on a server that knows ada's session; `post` answers the status of a request made as the caller named, `get` the status and the body. */
export function servedPersonServer(routes: ServerRoute[]) {
  const pool = sessionPool();
  const server = Hapi.server();

  setPool(pool as never);
  registerBearerScope(server, () => pool);
  registerPersonAppClientGuard(server);
  server.route(routes);

  return {
    pool,
    post: (caller: Caller, url: string, payload: object = {}) =>
      postAs(server, caller, url, payload),
    get: (caller: Caller, url: string) => getAs(server, caller, url),
  };
}

async function postAs(
  server: Hapi.Server,
  caller: Caller,
  url: string,
  payload: object,
): Promise<number> {
  const answer = await server.inject({
    method: "POST",
    url,
    payload,
    headers: { authorization: `Bearer ${CALLERS[caller]}` },
  });

  return answer.statusCode;
}

async function getAs(server: Hapi.Server, caller: Caller, url: string) {
  const answer = await server.inject({
    method: "GET",
    url,
    headers: { authorization: `Bearer ${CALLERS[caller]}` },
  });

  return { status: answer.statusCode, body: answer.result };
}

/** Runs `work` inside a handler serving the caller named, and answers the status the handler ended with. */
export function servedAs(
  caller: Caller,
  work: (pool: Pool) => Promise<unknown>,
): Promise<number> {
  const served = servedPersonServer([
    {
      method: "POST",
      path: "/api/work",
      options: bearerScope("write"),
      handler: async () => {
        await work(served.pool);

        return { done: true };
      },
    },
  ]);

  return served.post(caller, "/api/work");
}

function sessionPool(): Pool {
  return {
    query: async (sql: string) => ({ rows: rowsFor(String(sql)) }),
  } as unknown as Pool;
}

function rowsFor(sql: string): object[] {
  if (sql.startsWith("UPDATE pipeline.api_tokens")) {
    return [SESSION_ROW];
  }

  if (sql.includes("pipeline.user_session_tokens")) {
    return [STORED_TOKEN_ROW];
  }

  return sql.includes("pipeline.api_tokens") ? [SESSION_ROW] : [];
}

const SIGNED_IN = new Date("2026-11-28T10:00:00.000Z");

const SESSION_ROW = {
  id: "session-ada",
  scopes: ["admin"],
  kind: "user",
  github_id: "4242",
  login: "ada",
  displayName: "Ada",
  avatarUrl: null,
  repos: ["acme/app"],
  github_repo_ids: [],
  reposRefreshedAt: SIGNED_IN,
  membership_checked_at: SIGNED_IN,
  startedAt: SIGNED_IN,
  expiresAt: null,
};

const STORED_TOKEN_ROW = {
  tokenId: "session-ada",
  encryptedTokens: encryptTokenPair(
    { accessToken: PERSON_GITHUB_TOKEN },
    TOKEN_KEY,
  ),
  accessTokenExpiresAt: new Date("2100-01-01T00:00:00.000Z"),
  refreshTokenExpiresAt: null,
  refreshingUntil: null,
};
