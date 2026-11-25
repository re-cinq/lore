import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "@hapi/hapi";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";

const ADMIN_TOKEN = "ci-token-acceptance-admin";
const ORIGINAL_ENV = { ...process.env };

interface RepoFixture {
  id: string;
  owner: string;
  name: string;
  full_name: string;
  github_id: string;
  owner_id: string;
  default_branch: string;
  ci_auth_mode: string | null;
}

describe("POST /api/repos/{owner}/{repo}/ci-token CI auth mode (FR-445, FR-446, FR-484)", () => {
  beforeEach(() => {
    delete process.env.LORE_DGRAPH_HTTP;
    delete process.env.GITHUB_HOST;
    delete process.env.LORE_CI_IDENTITY_TOKENS;
    process.env.LORE_INGEST_TOKEN = ADMIN_TOKEN;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    setPool(null as never);
  });

  it("records ci_auth_mode identity and returns ci_auth identity when LORE_CI_IDENTITY_TOKENS is true", async () => {
    process.env.LORE_CI_IDENTITY_TOKENS = "true";
    const { server, repos } = serverWithRepo();
    const res = await postCiToken(server, "acme/app");

    expect({
      statusCode: res.statusCode,
      ciAuth: res.body.ci_auth,
      recordedMode: repos[0]?.ci_auth_mode,
    }).toEqual({
      statusCode: 201,
      ciAuth: "identity",
      recordedMode: "identity",
    });
  });

  it("records ci_auth_mode token and returns ci_auth token when LORE_CI_IDENTITY_TOKENS is false", async () => {
    process.env.LORE_CI_IDENTITY_TOKENS = "false";
    const { server, repos } = serverWithRepo();
    const res = await postCiToken(server, "acme/app");

    expect({
      statusCode: res.statusCode,
      ciAuth: res.body.ci_auth,
      recordedMode: repos[0]?.ci_auth_mode,
    }).toEqual({
      statusCode: 201,
      ciAuth: "token",
      recordedMode: "token",
    });
  });

  it("treats unset LORE_CI_IDENTITY_TOKENS with unset GITHUB_HOST as identity on both the answer and lore.repos", async () => {
    const { server, repos } = serverWithRepo();
    const res = await postCiToken(server, "acme/app");

    expect({
      statusCode: res.statusCode,
      ciAuth: res.body.ci_auth,
      recordedMode: repos[0]?.ci_auth_mode,
    }).toEqual({
      statusCode: 201,
      ciAuth: "identity",
      recordedMode: "identity",
    });
  });
});

async function postCiToken(
  server: Server,
  repo: string,
): Promise<{ statusCode: number; body: Record<string, unknown> }> {
  const response = await server.inject({
    method: "POST",
    url: `/api/repos/${repo}/ci-token`,
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
  });

  return {
    statusCode: response.statusCode,
    body: JSON.parse(response.payload) as Record<string, unknown>,
  };
}

function serverWithRepo() {
  const repos: RepoFixture[] = [
    {
      id: "r-acme",
      owner: "acme",
      name: "app",
      full_name: "acme/app",
      github_id: "101",
      owner_id: "7",
      default_branch: "main",
      ci_auth_mode: null,
    },
  ];
  const mintedTokens: unknown[][] = [];

  const handleQuery = (rawSql: string, params: unknown[] = []) => {
    const sql = String(rawSql);

    if (/update\s+lore\.repos\b/i.test(sql)) {
      applyRepoUpdate(sql, params, repos);

      return { rows: [], rowCount: 1 };
    }

    if (sql.includes("lore.repos")) {
      return { rows: repoQueryRows(sql, params, repos), rowCount: 1 };
    }

    if (sql.startsWith("INSERT INTO pipeline.api_tokens")) {
      mintedTokens.push(params);

      return { rows: [{ id: "tok-1" }], rowCount: 1 };
    }

    return { rows: [], rowCount: 0 };
  };

  const pool = makePool();

  pool.query.mockImplementation(async (sql: string, params?: unknown[]) =>
    handleQuery(sql, params),
  );
  pool.__client.query.mockImplementation(
    async (sql: string, params?: unknown[]) => handleQuery(sql, params),
  );
  setPool(pool as never);

  return { server: buildServer(() => pool as never), repos, mintedTokens };
}

function repoQueryRows(
  sql: string,
  params: unknown[],
  repos: RepoFixture[],
): Array<Record<string, unknown>> {
  const target = params[0] ? String(params[0]).toLowerCase() : "";
  const match = repos.find((r) => r.full_name.toLowerCase() === target);

  if (!match) {
    return [];
  }

  if (sql.includes("id_count")) {
    return [{ github_id: match.github_id, id_count: 1 }];
  }

  if (sql.includes("onboarded")) {
    return [{ onboarded: 1 }];
  }

  return [
    {
      ...match,
      fullName: match.full_name,
      githubId: match.github_id,
      ownerId: match.owner_id,
      defaultBranch: match.default_branch,
    },
  ];
}

function applyRepoUpdate(
  sql: string,
  params: unknown[],
  repos: RepoFixture[],
): void {
  const match = /ci_auth_mode\s*=\s*(?:\$(\d+)|'([^']+)')/i.exec(sql);

  if (!match) {
    return;
  }

  const mode = match[1]
    ? String(params[Number(match[1]) - 1])
    : String(match[2]);
  const repoParam = params.find(
    (p): p is string => typeof p === "string" && p.includes("/"),
  );
  const target = repoParam
    ? repos.find((r) => r.full_name.toLowerCase() === repoParam.toLowerCase())
    : repos[0];

  if (target) {
    target.ci_auth_mode = mode;
  }
}
