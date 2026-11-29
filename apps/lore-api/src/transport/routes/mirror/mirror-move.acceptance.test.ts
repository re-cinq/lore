import { randomBytes } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { setAppClientWriteGuard } from "@re-cinq/lore-shared/project/lib/app-client-guard.js";

const ENV_SNAPSHOT = vi.hoisted(() => ({ ...process.env }));
const TOKEN_KEY = randomBytes(32).toString("base64");

vi.hoisted(async () => {
  const { generateKeyPairSync } = await import("node:crypto");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

  process.env.LORE_INGEST_TOKEN = "test-ingest-token";
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString();
  process.env.GITHUB_APP_INSTALLATION_ID = "99999999";
});

import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { buildServer } from "../../../app/build-server.js";
import { encryptTokenPair } from "../../../work/auth/token-cipher.js";

const PRIVATE = "primary-org/private-app";
const MIRROR = "secondary-org/public-app";
const PERSON_GITHUB_TOKEN = "ghu_ada_access";
const INSTALLED_AT = new Date("2026-09-10T20:00:00.000Z");

describe("POST /api/repos/{owner}/{repo}/mirror/move multi-organization installation routing", () => {
  useRateLimitSafeClock();

  afterEach(() => {
    setAppClientWriteGuard(null);
    setPool(null as never);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    process.env = { ...ENV_SNAPSHOT };
  });

  it("sets LORE_MIRROR through the mirror owner's recorded installation for a service token and through the person's token for a signed-in person", async () => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = TOKEN_KEY;
    process.env.GITHUB_APP_CLIENT_ID = "Iv1.testclient";
    process.env.GITHUB_APP_CLIENT_SECRET = "app-client-secret";
    const installations = await seedInstallations();
    const pool = mirrorMovePool(installations);

    setPool(pool as never);
    const { mintedInstallations, variableAuthHeaders } = stubGitHubFetch();
    const server = buildServer(() => pool as never);

    const serviceRes = await server.inject({
      method: "POST",
      url: `/api/repos/${PRIVATE}/mirror/move`,
      headers: AUTH,
      payload: { confirm: MIRROR },
    });
    const personRes = await server.inject({
      method: "POST",
      url: `/api/repos/${PRIVATE}/mirror/move`,
      headers: { authorization: "Bearer ada-session" },
      payload: { confirm: MIRROR },
    });

    expect({
      statuses: [serviceRes.statusCode, personRes.statusCode],
      mintedInstallations,
      variableAuthHeaders,
    }).toEqual({
      statuses: [200, 200],
      mintedInstallations: ["81111111"],
      variableAuthHeaders: [
        "token ghs_inst_81111111",
        `token ${PERSON_GITHUB_TOKEN}`,
      ],
    });
  });

  it("mints no installation token and leaves LORE_MIRROR unset on secondary-org/public-app when reading lore.github_installations fails for a service token", async () => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    const pool = mirrorMovePool(await seedInstallations(), {
      installationsError: new Error("connection terminated"),
    });

    setPool(pool as never);
    const { mintedInstallations, variableAuthHeaders } = stubGitHubFetch();
    const server = buildServer(() => pool as never);

    const res = await server.inject({
      method: "POST",
      url: `/api/repos/${PRIVATE}/mirror/move`,
      headers: AUTH,
      payload: { confirm: MIRROR },
    });

    expect({
      status: res.statusCode,
      mirrorVariableSet: (res.result as { mirror_variable?: { set: boolean } })
        .mirror_variable?.set,
      mintedInstallations,
      variableAuthHeaders,
    }).toEqual({
      status: 200,
      mirrorVariableSet: false,
      mintedInstallations: [],
      variableAuthHeaders: [],
    });
  });
});

async function seedInstallations(): Promise<InMemoryGithubInstallations> {
  const store = new InMemoryGithubInstallations(() => INSTALLED_AT);

  await store.upsert({
    installationId: "99999999",
    accountLogin: "primary-org",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });
  await store.upsert({
    installationId: "81111111",
    accountLogin: "secondary-org",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });

  return store;
}

function mirrorMovePool(
  installations: InMemoryGithubInstallations,
  { installationsError }: { installationsError?: Error } = {},
) {
  const pool = makePool();
  const runQuery = async (rawSql: unknown, params: unknown[] = []) => {
    const sql = String(rawSql);

    if (sql.includes("lore.github_installations")) {
      return queryInstallations(installations, sql, params);
    }

    const rows = fixedRowsFor(sql);

    return { rows, rowCount: rows.length };
  };

  const answer = installationsError
    ? failingOnInstallations(installationsError, runQuery)
    : runQuery;

  pool.query.mockImplementation(answer);
  pool.__client.query.mockImplementation(answer);

  return pool;
}

function fixedRowsFor(sql: string): unknown[] {
  const answers: [string, unknown[]][] = [
    ["SELECT r.github_id", [{ github_id: "1001", id_count: 1 }]],
    [
      "SELECT settings FROM lore.repos",
      [{ settings: { public_mirror: MIRROR } }],
    ],
    ["FROM lore.repos WHERE LOWER(full_name) = LOWER($1)", [REPO_ROW]],
    ["SELECT team FROM lore.repos", [{ team: null }]],
    [
      "AS held, (SELECT count(*) FROM moving)::int AS moved",
      [{ held: 0, moved: 0 }],
    ],
    ["UPDATE pipeline.api_tokens", [SESSION_ROW]],
    ["pipeline.user_session_tokens", [STORED_TOKEN_ROW]],
    ["FROM pipeline.api_tokens", [SESSION_ROW]],
  ];

  return answers.find(([fragment]) => sql.includes(fragment))?.[1] ?? [];
}

function failingOnInstallations(
  error: Error,
  runQuery: (rawSql: unknown, params?: unknown[]) => Promise<unknown>,
) {
  return async (rawSql: unknown, params?: unknown[]) => {
    if (String(rawSql).includes("lore.github_installations")) {
      throw error;
    }

    return runQuery(rawSql, params);
  };
}

async function queryInstallations(
  installations: InMemoryGithubInstallations,
  sql: string,
  params: unknown[],
) {
  if (!sql.includes("lower(account_login) = lower($1)")) {
    const rows = (await installations.list()).map(toInstallationRow);

    return { rows, rowCount: rows.length };
  }

  const found = await installations.findByAccount(String(params[0]));
  const rows = found ? [toInstallationRow(found)] : [];

  return { rows, rowCount: rows.length };
}

function toInstallationRow(row: {
  installationId: string;
  accountLogin: string;
  accountType: string;
  repositorySelection: string;
  suspendedAt: Date | null;
  installedAt: Date;
  updatedAt: Date;
}) {
  return {
    installation_id: row.installationId,
    account_login: row.accountLogin,
    account_type: row.accountType,
    repository_selection: row.repositorySelection,
    suspended_at: row.suspendedAt,
    installed_at: row.installedAt,
    updated_at: row.updatedAt,
  };
}

const REPO_ROW = {
  id: "repo-1",
  owner: "primary-org",
  name: "private-app",
  full_name: PRIVATE,
  team: null,
  onboarded_at: INSTALLED_AT,
  last_ingested_at: null,
  onboarding_pr_url: null,
  onboarding_pr_merged: true,
  settings: { public_mirror: MIRROR },
  outcome_stats: null,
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

const SIGNED_IN = new Date("2026-11-28T10:00:00.000Z");

const SESSION_ROW = {
  id: "session-ada",
  scopes: ["admin"],
  kind: "user",
  github_id: "4242",
  login: "ada",
  displayName: "Ada",
  avatarUrl: null,
  repos: [PRIVATE],
  github_repo_ids: [],
  encryptedTokens: STORED_TOKEN_ROW.encryptedTokens,
  reposRefreshedAt: SIGNED_IN,
  membership_checked_at: SIGNED_IN,
  startedAt: SIGNED_IN,
  expiresAt: null,
};

function stubGitHubFetch() {
  const mintedInstallations: string[] = [];
  const variableAuthHeaders: string[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const { pathname } = new URL(
        typeof input === "string" ? input : input.toString(),
      );
      const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
        pathname,
      );

      if (tokenMatch) {
        mintedInstallations.push(tokenMatch[1]);

        return jsonResponse(201, {
          token: `ghs_inst_${tokenMatch[1]}`,
          expires_at: "2099-01-01T00:00:00Z",
        });
      }

      if (pathname === `/repos/${PRIVATE}/collaborators/ada/permission`) {
        return jsonResponse(200, { permission: "admin" });
      }

      if (pathname === `/repos/${MIRROR}/actions/variables/LORE_MIRROR`) {
        variableAuthHeaders.push(authorizationOf(input, init));

        return new Response(null, { status: 204 });
      }

      return jsonResponse(404, { message: `Unhandled ${pathname}` });
    }),
  );

  return { mintedInstallations, variableAuthHeaders };
}

function authorizationOf(
  input: string | URL | Request,
  init?: RequestInit,
): string {
  const headers =
    init?.headers ?? (input instanceof Request ? input.headers : undefined);

  return headers ? (new Headers(headers).get("authorization") ?? "") : "";
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
