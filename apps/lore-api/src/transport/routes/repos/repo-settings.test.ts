import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

vi.mock("../../../outbound/project-boot.js", () => ({
  projectFor: vi.fn(async () => ({
    repo: { defaultBranch: async () => "main" },
    pulls: {
      getBranchRule: async () => ({
        requiredApprovals: 1,
        codeOwnersReview: true,
        requiredChecks: ["build"],
      }),
    },
  })),
}));

vi.mock("../../../outbound/github-client.js", () => ({
  getOctokit: vi.fn(),
  isAppConfigured: vi.fn().mockReturnValue(true),
}));

const originalEnv = { ...process.env };

describe("PUT /api/repos/{owner}/{repo}/settings", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  function put(payload: unknown, pool: unknown = makePool()) {
    return buildServer(() => pool as never).inject({
      method: "PUT",
      url: "/api/repos/re-cinq/lore/settings",
      headers: AUTH,
      payload: JSON.stringify(payload),
    });
  }

  async function savedMaxOpenPrs(maxOpenPrs: number | null) {
    const pool = makePool();

    pool.query
      .mockResolvedValueOnce({
        rows: [{ full_name: "re-cinq/lore", team: null }],
      })
      .mockResolvedValue({ rows: [] });
    const res = await put(
      { settings: { implementation_loop: { max_open_prs: maxOpenPrs } } },
      pool,
    );
    const stored = pool.query.mock.calls
      .flatMap(([, values]) => (values as string[] | undefined) ?? [])
      .find((value) => String(value).includes("max_open_prs"));

    return { status: res.statusCode, stored };
  }

  it("returns 503 when pool is null", async () => {
    expect((await put({ team: "platform" }, null)).statusCode).toBe(503);
  });

  it("returns 404 for a repo with no row", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({ rows: [] });

    expect((await put({ team: "platform" }, pool)).statusCode).toBe(404);
  });

  it("updates the team and merges the settings patch", async () => {
    const pool = makePool();

    pool.query
      .mockResolvedValueOnce({
        rows: [{ full_name: "re-cinq/lore", team: null }],
      })
      .mockResolvedValue({ rows: [] });

    const res = await put(
      { team: "platform", settings: { auto_review: true } },
      pool,
    );

    expect(res.statusCode).toBe(200);
    const update = pool.query.mock.calls.find(([sql]) =>
      String(sql).includes("UPDATE lore.repos"),
    );

    expect(update?.[0]).toContain("team = $1");
    expect(update?.[0]).toContain("COALESCE(settings, '{}') || $2::jsonb");
  });

  it("returns 400 for a patch that carries a dark_factory block", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({
      rows: [{ full_name: "re-cinq/lore", team: null }],
    });
    const res = await put(
      { settings: { dark_factory: { review: "never" } } },
      pool,
    );

    expect(res.statusCode).toBe(400);
    expect(res.result).toMatchObject({
      error: "dark_factory settings were removed on 2026-10-02",
    });
    expect(
      pool.query.mock.calls.some(([sql]) =>
        String(sql).includes("UPDATE lore.repos"),
      ),
    ).toBe(false);
  });

  it("emits internal.repo.team_changed when the team value changes", async () => {
    const pool = makePool();

    pool.query
      .mockResolvedValueOnce({
        rows: [{ full_name: "re-cinq/lore", team: null }],
      })
      .mockResolvedValue({ rows: [] });
    await put({ team: "platform" }, pool);

    const event = pool.query.mock.calls.find(([sql]) =>
      String(sql).includes("INSERT INTO pipeline.events"),
    );

    expect(event?.[1]).toEqual([
      "internal.repo.team_changed",
      "internal",
      JSON.stringify({ repo: "re-cinq/lore" }),
      "re-cinq/lore",
      null,
    ]);
  });

  it("emits no event when the posted team equals the stored one", async () => {
    const pool = makePool();

    pool.query
      .mockResolvedValueOnce({
        rows: [{ full_name: "re-cinq/lore", team: "platform" }],
      })
      .mockResolvedValue({ rows: [] });
    await put({ team: "platform" }, pool);

    expect(
      pool.query.mock.calls.some(([sql]) =>
        String(sql).includes("INSERT INTO pipeline.events"),
      ),
    ).toBe(false);
  });

  it("still saves when the team_changed event insert fails", async () => {
    const pool = makePool();

    pool.query
      .mockResolvedValueOnce({
        rows: [{ full_name: "re-cinq/lore", team: null }],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new Error("events table down"));

    const res = await put({ team: "platform" }, pool);

    expect(res.statusCode).toBe(200);
    expect(res.result).toEqual({ ok: true });
  });

  it("returns 400 for a digest block with a weekday of 9", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({
      rows: [{ full_name: "re-cinq/lore", team: null }],
    });
    const res = await put(
      { settings: { digest: { enabled: true, days: [1, 9] } } },
      pool,
    );

    expect(res.statusCode).toBe(400);
    expect(pool.query.mock.calls.length).toBe(1);
  });

  it("returns 400 for a digest block whose timezone is not an IANA zone", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({
      rows: [{ full_name: "re-cinq/lore", team: null }],
    });
    const res = await put(
      {
        settings: { digest: { enabled: true, timezone: "Mars/Olympus_Mons" } },
      },
      pool,
    );

    expect({
      status: res.statusCode,
      queries: pool.query.mock.calls.length,
    }).toEqual({
      status: 400,
      queries: 1,
    });
  });

  it("merges digest: null so a repo can clear its digest block", async () => {
    const pool = makePool();

    pool.query
      .mockResolvedValueOnce({
        rows: [{ full_name: "re-cinq/lore", team: null }],
      })
      .mockResolvedValue({ rows: [] });
    const res = await put({ settings: { digest: null } }, pool);

    expect(res.statusCode).toBe(200);
  });

  it("merges a well-formed digest block", async () => {
    const pool = makePool();

    pool.query
      .mockResolvedValueOnce({
        rows: [{ full_name: "re-cinq/lore", team: null }],
      })
      .mockResolvedValue({ rows: [] });
    const res = await put(
      {
        settings: {
          digest: { enabled: true, time: "08:30", days: [1, 2, 3, 4, 5] },
        },
      },
      pool,
    );

    expect(res.statusCode).toBe(200);
  });

  it("returns 400 when the patch names no field to update", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({
      rows: [{ full_name: "re-cinq/lore", team: null }],
    });

    expect((await put({}, pool)).statusCode).toBe(400);
  });

  it("returns 400 for an auto_merge.min_age_hours of -1", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({
      rows: [{ full_name: "re-cinq/lore", team: null }],
    });

    const res = await put(
      { settings: { auto_merge: { min_age_hours: -1 } } },
      pool,
    );

    expect(res.statusCode).toBe(400);
  });

  it.each([0, 6, 2.5, "3"])(
    "returns 400 for an implementation_loop.max_parallel of %s",
    async (maxParallel) => {
      const pool = makePool();

      pool.query.mockResolvedValue({
        rows: [{ full_name: "re-cinq/lore", team: null }],
      });

      const res = await put(
        { settings: { implementation_loop: { max_parallel: maxParallel } } },
        pool,
      );

      expect({ status: res.statusCode, result: res.result }).toMatchObject({
        status: 400,
        result: {
          error:
            "implementation_loop.max_parallel must be a whole number from 1 to 5",
        },
      });
    },
  );

  it("saves an implementation_loop.max_parallel of 3 beside the Loops tab's enabled switch", async () => {
    const pool = makePool();

    pool.query
      .mockResolvedValueOnce({
        rows: [{ full_name: "re-cinq/lore", team: null }],
      })
      .mockResolvedValue({ rows: [] });
    const res = await put(
      { settings: { implementation_loop: { max_parallel: 3 } } },
      pool,
    );

    expect(res.statusCode).toBe(200);
    expect(
      pool.query.mock.calls.some(
        ([sql, values]) =>
          String(sql).includes("implementation_loop") &&
          (values as string[]).includes('{"max_parallel":3}'),
      ),
    ).toBe(true);
  });

  it.each([0, 101, 2.5, "3"])(
    "returns 400 naming max_open_prs for an implementation_loop.max_open_prs of %s",
    async (maxOpenPrs) => {
      const pool = makePool();

      pool.query.mockResolvedValue({
        rows: [{ full_name: "re-cinq/lore", team: null }],
      });

      const res = await put(
        { settings: { implementation_loop: { max_open_prs: maxOpenPrs } } },
        pool,
      );

      expect({ status: res.statusCode, result: res.result }).toMatchObject({
        status: 400,
        result: {
          error:
            "implementation_loop.max_open_prs must be a whole number from 1 to 100, or null for the default of 20",
        },
      });
    },
  );

  it("saves an implementation_loop.max_open_prs of 4, and of null for the default of 20, through the block merge", async () => {
    const saved = [];

    for (const maxOpenPrs of [4, null]) {
      saved.push(await savedMaxOpenPrs(maxOpenPrs));
    }

    expect(saved).toEqual([
      { status: 200, stored: '{"max_open_prs":4}' },
      { status: 200, stored: '{"max_open_prs":null}' },
    ]);
  });

  it("returns 400 for a context_backend of dgraph", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({
      rows: [{ full_name: "re-cinq/lore", team: null }],
    });
    const res = await put({ settings: { context_backend: "dgraph" } }, pool);

    expect({ status: res.statusCode, result: res.result }).toMatchObject({
      status: 400,
      result: { error: "context_backend must be lore, utopia or both" },
    });
  });

  it("returns 400 for a knowledge_layer of both, which is no layer", async () => {
    const pool = makePool();

    pool.query.mockResolvedValue({
      rows: [{ full_name: "re-cinq/lore", team: null }],
    });
    const res = await put({ settings: { knowledge_layer: "both" } }, pool);

    expect({ status: res.statusCode, result: res.result }).toMatchObject({
      status: 400,
      result: { error: "knowledge_layer must be lore, utopia or null" },
    });
  });

  it("stores a knowledge_layer of null, which takes re-cinq/lore back to the install's layer", async () => {
    const pool = makePool();

    pool.query
      .mockResolvedValueOnce({
        rows: [{ full_name: "re-cinq/lore", team: null }],
      })
      .mockResolvedValue({ rows: [] });
    const res = await put({ settings: { knowledge_layer: null } }, pool);
    const stored = pool.query.mock.calls
      .flatMap(([, values]) => (values as string[] | undefined) ?? [])
      .find((value) => String(value).includes("knowledge_layer"));

    expect({ status: res.statusCode, stored }).toEqual({
      status: 200,
      stored: JSON.stringify({ knowledge_layer: null }),
    });
  });

  it("merges the implementation_loop block key by key, so saving done_check keeps the Loops tab's enabled switch", async () => {
    const pool = makePool();

    pool.query
      .mockResolvedValueOnce({
        rows: [{ full_name: "re-cinq/lore", team: null }],
      })
      .mockResolvedValue({ rows: [] });
    const res = await put(
      { settings: { implementation_loop: { done_check: true } } },
      pool,
    );
    const updateSql = pool.query.mock.calls
      .map(([sql]) => String(sql))
      .find((sql) => sql.includes("UPDATE lore.repos"));

    expect({
      status: res.statusCode,
      mergesBlock: updateSql?.includes(
        "jsonb_build_object('implementation_loop'",
      ),
    }).toEqual({ status: 200, mergesBlock: true });
  });
});
