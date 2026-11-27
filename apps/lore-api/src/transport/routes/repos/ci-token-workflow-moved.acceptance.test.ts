import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Server } from "@hapi/hapi";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";

const ADMIN_TOKEN = "ci-token-workflow-moved-admin";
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
  workflow_moved: boolean;
}

describe("POST /api/repos/{owner}/{repo}/ci-token workflow_moved (FR-513)", () => {
  beforeEach(() => {
    delete process.env.LORE_DGRAPH_HTTP;
    delete process.env.GITHUB_HOST;
    process.env.LORE_CI_IDENTITY_TOKENS = "true";
    process.env.LORE_INGEST_TOKEN = ADMIN_TOKEN;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    setPool(null as never);
  });

  it("returns workflow_moved true on POST /api/repos/{owner}/{repo}/ci-token when the repository's workflow is moved, and false otherwise", async () => {
    const movedServer = serverWithRepo({ workflowMoved: true });
    const movedResponse = await postCiToken(movedServer, "acme/app");
    const unmovedServer = serverWithRepo({ workflowMoved: false });
    const unmovedResponse = await postCiToken(unmovedServer, "acme/app");

    expect({
      movedStatus: movedResponse.statusCode,
      movedFlag: movedResponse.body.workflow_moved,
      unmovedStatus: unmovedResponse.statusCode,
      unmovedFlag: unmovedResponse.body.workflow_moved,
    }).toEqual({
      movedStatus: 201,
      movedFlag: true,
      unmovedStatus: 201,
      unmovedFlag: false,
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

function serverWithRepo({ workflowMoved }: { workflowMoved: boolean }): Server {
  const repos: RepoFixture[] = [
    {
      id: "r-acme",
      owner: "acme",
      name: "app",
      full_name: "acme/app",
      github_id: "101",
      owner_id: "7",
      default_branch: "main",
      ci_auth_mode: "identity",
      workflow_moved: workflowMoved,
    },
  ];

  const handleQuery = (rawSql: string, params: unknown[] = []) => {
    const sql = String(rawSql);

    if (/update\s+lore\.repos\b/i.test(sql)) {
      return { rows: [], rowCount: 1 };
    }

    if (sql.includes("lore.repos")) {
      return { rows: repoQueryRows(sql, params, repos), rowCount: 1 };
    }

    if (sql.startsWith("INSERT INTO pipeline.api_tokens")) {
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

  return buildServer(() => pool as never);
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
