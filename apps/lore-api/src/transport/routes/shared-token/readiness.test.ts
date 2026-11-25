import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LEGACY_TOKEN,
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";
import { resolvePrincipal } from "../../http/auth.js";

const ORIGINAL_ENV = { ...process.env };
const URL = "/api/shared-token/readiness";

function poolRecordingQueries() {
  const pool = makePool();
  const sqls: string[] = [];

  pool.query.mockImplementation(async (sql: unknown) => {
    sqls.push(String(sql));

    return { rows: [] };
  });

  return { pool, sqls };
}

describe("GET /api/shared-token/readiness refusals", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("refuses a caller with no credential with 401 and records no use", async () => {
    const { pool, sqls } = poolRecordingQueries();

    const res = await buildServer(() => pool as never).inject({
      method: "GET",
      url: URL,
    });

    expect(res.statusCode).toBe(401);
    expect(sqls.filter((s) => s.includes("shared_token_uses"))).toEqual([]);
  });

  it("refuses a made-up bearer that only starts with the shared token with 401 and records no use", async () => {
    const { pool, sqls } = poolRecordingQueries();

    const res = await buildServer(() => pool as never).inject({
      method: "GET",
      url: URL,
      headers: { authorization: `Bearer ${LEGACY_TOKEN}-forged` },
    });

    expect(res.statusCode).toBe(401);
    expect(sqls.filter((s) => s.includes("shared_token_uses"))).toEqual([]);
  });

  it("refuses instead of reporting readiness when the window row is missing", async () => {
    const { pool } = poolRecordingQueries();

    const res = await buildServer(() => pool as never).inject({
      method: "GET",
      url: URL,
      headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
    });

    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    expect(res.payload).not.toContain('"ready"');
  });

  it("refuses instead of reporting readiness when the readiness query errors", async () => {
    const pool = makePool();

    pool.query.mockImplementation(async (sql: unknown) => {
      enforceTrue(
        !String(sql).includes("shared_token_window"),
        Error,
        "connection reset",
      );

      return { rows: [] };
    });

    const res = await buildServer(() => pool as never).inject({
      method: "GET",
      url: URL,
      headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
    });

    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    expect(res.payload).not.toContain('"ready"');
  });
});

describe("resolvePrincipal with the shared token and no database (FR-406)", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("refuses with 503 shared_token_use_unrecorded when there is no pool to record the use in", async () => {
    await expect(
      resolvePrincipal(null, LEGACY_TOKEN, "lore-cli/1"),
    ).rejects.toMatchObject({
      output: {
        statusCode: 503,
        payload: { error: "shared_token_use_unrecorded" },
      },
    });
  });
});
