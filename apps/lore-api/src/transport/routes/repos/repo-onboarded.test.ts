import { describe, it, expect, beforeEach, afterEach } from "vitest";

import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };

describe("PUT /api/repos/{owner}/{repo}/onboarded", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("marks re-cinq/lore onboarded and records repo_marked_onboarded in the audit log for an admin token", async () => {
    const pool = makePool();

    pool.query
      .mockResolvedValueOnce({
        rows: [{ full_name: "re-cinq/lore", settings: {} }],
      })
      .mockResolvedValue({ rows: [] });

    const res = await buildServer(() => pool as never).inject({
      method: "PUT",
      url: "/api/repos/re-cinq/lore/onboarded",
      headers: AUTH,
      payload: {},
    });

    const writes = writesOf(pool.query.mock.calls);

    expect({ status: res.statusCode, writes }).toMatchObject({
      status: 200,
      writes: [
        {
          sql: expect.stringContaining("onboarding_pr_merged"),
          params: expect.arrayContaining(["re-cinq/lore"]),
        },
        {
          sql: expect.stringContaining("INSERT INTO pipeline.audit_log"),
          params: expect.arrayContaining([
            "repo_marked_onboarded",
            "re-cinq/lore",
          ]),
        },
      ],
    });
  });

  it("refuses a read-scoped token with 403 and writes nothing", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [{ scopes: ["read"] }] });

    const res = await buildServer(() => pool as never).inject({
      method: "PUT",
      url: "/api/repos/re-cinq/lore/onboarded",
      headers: { authorization: "Bearer db-read" },
    });

    const writes = writesOf(pool.query.mock.calls);

    expect({ status: res.statusCode, writes }).toEqual({
      status: 403,
      writes: [],
    });
  });
});

function writesOf(calls: unknown[][]) {
  return calls
    .map(([sql, params]) => ({ sql: String(sql), params }))
    .filter(({ sql }) =>
      /UPDATE\s+lore\.repos|INSERT\s+INTO\s+pipeline\.audit_log/.test(sql),
    );
}
