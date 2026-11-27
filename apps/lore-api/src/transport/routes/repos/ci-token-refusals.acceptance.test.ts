import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";

const ADMIN_TOKEN = "ci-token-refusals-admin";
const ORIGINAL_ENV = { ...process.env };

describe("POST /api/repos/{owner}/{repo}/ci-token refusals write no CI auth mode (FR-484)", () => {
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

  it("refuses a caller with no credential with 401, recording no mode and minting no key", async () => {
    const lore = fakeLore();
    const res = await lore.post(undefined);

    expect({ status: res.statusCode, writes: lore.writes }).toEqual({
      status: 401,
      writes: [],
    });
  });

  it("refuses a caller with a made-up credential with 401, recording no mode and minting no key", async () => {
    const lore = fakeLore();
    const res = await lore.post("Bearer made-up-token");

    expect({ status: res.statusCode, writes: lore.writes }).toEqual({
      status: 401,
      writes: [],
    });
  });

  it("refuses when LORE_CI_IDENTITY_TOKENS holds neither true nor false, recording no mode and minting no key", async () => {
    process.env.LORE_CI_IDENTITY_TOKENS = "yes";
    const lore = fakeLore();
    const res = await lore.post(`Bearer ${ADMIN_TOKEN}`);

    expect({ refused: res.statusCode >= 400, writes: lore.writes }).toEqual({
      refused: true,
      writes: [],
    });
  });

  it("refuses a repository Lore has not onboarded with 404, recording no mode and minting no key", async () => {
    const lore = fakeLore();
    const res = await lore.post(`Bearer ${ADMIN_TOKEN}`, "acme/unknown");

    expect({ status: res.statusCode, writes: lore.writes }).toEqual({
      status: 404,
      writes: [],
    });
  });

  it("refuses when GITHUB_HOST is set and LORE_CI_IDENTITY_TOKENS is not, recording no mode and minting no key", async () => {
    delete process.env.LORE_CI_IDENTITY_TOKENS;
    process.env.GITHUB_HOST = "github.example.com";
    const lore = fakeLore();
    const res = await lore.post(`Bearer ${ADMIN_TOKEN}`);

    expect({ refused: res.statusCode >= 400, writes: lore.writes }).toEqual({
      refused: true,
      writes: [],
    });
  });

  it("refuses when the repository's workflow_moved cannot be read, minting no key so the repository keeps the one it holds", async () => {
    const lore = fakeLore({ workflowMovedFails: true });
    const res = await lore.post(`Bearer ${ADMIN_TOKEN}`);

    expect({
      refused: res.statusCode >= 400,
      minted: lore.writes.includes("minted"),
    }).toEqual({
      refused: true,
      minted: false,
    });
  });
});

function fakeLore({ workflowMovedFails = false } = {}) {
  const writes: string[] = [];
  const handleQuery = (rawSql: string, params: unknown[] = []) => {
    const sql = String(rawSql);

    if (/ci_auth_mode\s*=/i.test(sql)) {
      writes.push(`ci_auth_mode:${String(params[1])}`);

      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith("INSERT INTO pipeline.api_tokens")) {
      writes.push("minted");

      return { rows: [{ id: "tok-1" }], rowCount: 1 };
    }

    enforceTrue(
      !(workflowMovedFails && sql.includes("workflow_moved")),
      Error,
      "connection terminated",
    );

    return selectRepoRows(sql, params);
  };
  const pool = makePool();

  pool.query.mockImplementation(async (sql: string, params?: unknown[]) =>
    handleQuery(sql, params),
  );
  pool.__client.query.mockImplementation(
    async (sql: string, params?: unknown[]) => handleQuery(sql, params),
  );
  setPool(pool as never);
  const server = buildServer(() => pool as never);

  const post = (authorization: string | undefined, repo = "acme/app") =>
    server.inject({
      method: "POST",
      url: `/api/repos/${repo}/ci-token`,
      headers: authorization ? { authorization } : {},
    });

  return { post, writes };
}

function selectRepoRows(sql: string, params: unknown[]) {
  if (
    sql.startsWith("SELECT github_id FROM lore.repos") &&
    params[0] === "acme/app"
  ) {
    return { rows: [{ github_id: "101" }], rowCount: 1 };
  }

  return { rows: [], rowCount: 0 };
}
