import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };
const NODE_IMAGE = "ghcr.io/re-cinq/lore-agent-node:latest";
const GO_IMAGE = "ghcr.io/re-cinq/lore-agent-go:latest";

interface PoolSetup {
  repo?: { base_image: string | null };
  token?: { scopes: string[] };
  failAudit?: boolean;
}

function poolOf({ repo, token, failAudit = false }: PoolSetup) {
  const pool = makePool();
  const answer = async (sql: unknown) => {
    const text = String(sql);

    enforceTrue(
      !(failAudit && /INSERT\s+INTO\s+pipeline\.audit_log/i.test(text)),
      Error,
      "audit_log unavailable",
    );

    if (/FROM lore\.repos/.test(text)) {
      return { rows: repo ? [{ team: null, ...repo }] : [] };
    }

    return { rows: /pipeline\.api_tokens/.test(text) && token ? [token] : [] };
  };

  pool.query.mockImplementation(answer);
  pool.__client.query.mockImplementation(answer);

  return pool;
}

function putSettings(
  pool: ReturnType<typeof makePool>,
  settings: unknown,
  headers: Record<string, string> = AUTH,
) {
  return buildServer(() => pool as never).inject({
    method: "PUT",
    url: "/api/repos/re-cinq/lore/settings",
    headers,
    payload: JSON.stringify({ settings }),
  });
}

function statementsOf(pool: ReturnType<typeof makePool>) {
  return [...pool.query.mock.calls, ...pool.__client.query.mock.calls].map(
    ([sql, params]) => ({ sql: String(sql), params: params as unknown[] }),
  );
}

function writesIn(pool: ReturnType<typeof makePool>) {
  return statementsOf(pool).filter(({ sql }) =>
    /UPDATE lore\.repos|INSERT\s+INTO\s+pipeline\.audit_log/i.test(sql),
  );
}

function auditRowsIn(pool: ReturnType<typeof makePool>) {
  return statementsOf(pool)
    .filter(({ sql }) => /INSERT\s+INTO\s+pipeline\.audit_log/i.test(sql))
    .map(({ params }) => ({
      event: params[0],
      repo: params[2],
      actor: params[3],
      payload: JSON.parse(String(params[4])) as unknown,
    }));
}

function writeOrderIn(pool: ReturnType<typeof makePool>) {
  return statementsOf(pool)
    .map(({ sql }) => sql.trim())
    .filter((sql) =>
      /^(BEGIN|COMMIT|UPDATE lore\.repos|INSERT\s+INTO\s+pipeline\.audit_log)/i.test(
        sql,
      ),
    )
    .map((sql) => sql.split(/\s+/)[0].toUpperCase());
}

describe("PUT /api/repos/{owner}/{repo}/settings base_image acceptance", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("accepts an approved base_image under admin scope with no approval pull request and writes a pipeline.audit_log row", async () => {
    const pool = poolOf({ repo: { base_image: null } });
    const res = await putSettings(pool, { base_image: NODE_IMAGE });

    expect({
      status: res.statusCode,
      body: res.result,
      persisted: writesIn(pool).some(({ params }) =>
        params.some((value) =>
          String(value).includes(`"base_image":"${NODE_IMAGE}"`),
        ),
      ),
      audit: auditRowsIn(pool),
    }).toEqual({
      status: 200,
      body: { ok: true },
      persisted: true,
      audit: [
        {
          event: "repo_base_image_changed",
          repo: "re-cinq/lore",
          actor: "service",
          payload: { from: null, to: NODE_IMAGE },
        },
      ],
    });
  });

  it("accepts null base_image to clear the setting with no approval pull request and writes a pipeline.audit_log row", async () => {
    const pool = poolOf({ repo: { base_image: NODE_IMAGE } });
    const res = await putSettings(pool, { base_image: null });

    expect({
      status: res.statusCode,
      cleared: writesIn(pool).some(({ params }) =>
        params.some((value) => String(value).includes('"base_image":null')),
      ),
      audit: auditRowsIn(pool).map(({ payload }) => payload),
    }).toEqual({
      status: 200,
      cleared: true,
      audit: [{ from: NODE_IMAGE, to: null }],
    });
  });

  it("writes the base_image audit row after the settings UPDATE, inside one transaction", async () => {
    const pool = poolOf({ repo: { base_image: null } });

    await putSettings(pool, { base_image: GO_IMAGE });

    expect(writeOrderIn(pool)).toEqual(["BEGIN", "UPDATE", "INSERT", "COMMIT"]);
  });

  it("writes no audit row when the page resends the stored base_image", async () => {
    const pool = poolOf({ repo: { base_image: NODE_IMAGE } });
    const res = await putSettings(pool, {
      base_image: NODE_IMAGE,
      context_backend: "lore",
    });

    expect({ status: res.statusCode, audit: auditRowsIn(pool) }).toEqual({
      status: 200,
      audit: [],
    });
  });

  it("saves the other settings of a repository whose stored base_image is off the approved list", async () => {
    const pool = poolOf({ repo: { base_image: "ubuntu:22.04" } });
    const res = await putSettings(pool, {
      base_image: "ubuntu:22.04",
      context_backend: "lore",
    });

    expect({
      status: res.statusCode,
      updated: writesIn(pool).some(({ sql }) =>
        sql.includes("UPDATE lore.repos"),
      ),
      audit: auditRowsIn(pool),
    }).toEqual({ status: 200, updated: true, audit: [] });
  });

  it("rejects an unapproved base_image with 400 and writes nothing", async () => {
    const pool = poolOf({ repo: { base_image: null } });
    const res = await putSettings(pool, {
      base_image: "ghcr.io/evil/custom:latest",
    });

    expect({ status: res.statusCode, writes: writesIn(pool) }).toEqual({
      status: 400,
      writes: [],
    });
  });

  it("rejects malformed or over-length base_image values with 400 and writes nothing", async () => {
    const outcomes = await Promise.all(
      [`${NODE_IMAGE}; rm -rf /`, `${"a".repeat(250)}:latest`].map(
        async (candidate) => {
          const pool = poolOf({ repo: { base_image: null } });
          const res = await putSettings(pool, { base_image: candidate });

          return { status: res.statusCode, writes: writesIn(pool) };
        },
      ),
    );

    expect(outcomes).toEqual([
      { status: 400, writes: [] },
      { status: 400, writes: [] },
    ]);
  });
});

describe("PUT /api/repos/{owner}/{repo}/settings base_image refusals", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("rejects a base_image of the wrong type or empty with 400 and writes nothing", async () => {
    const rejectedInputs: unknown[] = [
      42,
      true,
      {},
      [NODE_IMAGE],
      "",
      NODE_IMAGE.toUpperCase(),
      ` ${NODE_IMAGE}`,
    ];
    const outcomes = await Promise.all(
      rejectedInputs.map(async (candidate) => {
        const pool = poolOf({ repo: { base_image: null } });
        const res = await putSettings(pool, { base_image: candidate });

        return { status: res.statusCode, writes: writesIn(pool) };
      }),
    );

    expect({
      statuses: outcomes.map(({ status }) => status),
      writes: outcomes.flatMap(({ writes }) => writes),
    }).toEqual({
      statuses: rejectedInputs.map(() => 400),
      writes: [],
    });
  });

  it("leaves no unaudited base_image change behind when the pipeline.audit_log insert fails", async () => {
    const pool = poolOf({ repo: { base_image: null }, failAudit: true });
    const res = await putSettings(pool, { base_image: NODE_IMAGE });

    expect({
      status: res.statusCode,
      ending: writeOrderIn(pool).at(-1),
      rolledBack: statementsOf(pool).some(({ sql }) => /^ROLLBACK/.test(sql)),
    }).toEqual({ status: 500, ending: "INSERT", rolledBack: true });
  });

  it("refuses a base_image write with no credential or a made-up one with 401 and writes nothing", async () => {
    const pool = poolOf({ repo: { base_image: null } });
    const statuses = [
      (await putSettings(pool, { base_image: NODE_IMAGE }, {})).statusCode,
      (
        await putSettings(
          pool,
          { base_image: NODE_IMAGE },
          { authorization: "Bearer made-up-token" },
        )
      ).statusCode,
    ];

    expect({ statuses, writes: writesIn(pool) }).toEqual({
      statuses: [401, 401],
      writes: [],
    });
  });

  it("refuses a base_image write from a write-scoped token with 403 and writes nothing", async () => {
    const pool = poolOf({
      repo: { base_image: null },
      token: { scopes: ["read", "write"] },
    });
    const res = await putSettings(
      pool,
      { base_image: NODE_IMAGE },
      { authorization: "Bearer db-write" },
    );

    expect({ status: res.statusCode, writes: writesIn(pool) }).toEqual({
      status: 403,
      writes: [],
    });
  });

  it("refuses a base_image write for a repository with no row with 404 and writes no audit row", async () => {
    const pool = poolOf({});
    const res = await putSettings(pool, { base_image: NODE_IMAGE });

    expect({ status: res.statusCode, writes: writesIn(pool) }).toEqual({
      status: 404,
      writes: [],
    });
  });

  it("writes no base_image audit row when another field of the same patch is refused", async () => {
    const pool = poolOf({ repo: { base_image: null } });
    const res = await putSettings(pool, {
      base_image: NODE_IMAGE,
      public_mirror: "not a mirror name",
    });

    expect({ status: res.statusCode, writes: writesIn(pool) }).toEqual({
      status: 400,
      writes: [],
    });
  });
});
