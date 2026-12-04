import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";

const originalEnv = { ...process.env };

describe("task view reads", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  function get(url: string, pool: unknown = makePool()) {
    return buildServer(() => pool as never).inject({
      method: "GET",
      url,
      headers: AUTH,
    });
  }

  describe("GET /api/repo-tasks", () => {
    it("returns 503 when pool is null", async () => {
      expect(
        (await get("/api/repo-tasks?repo=re-cinq/lore", null)).statusCode,
      ).toBe(503);
    });

    it("returns re-cinq/lore's 5 most recent tasks with only the list's columns", async () => {
      const pool = makePool();

      pool.query.mockResolvedValue({
        rows: [
          {
            id: "t1",
            task_type: "review",
            status: "merged",
            target_repo: "re-cinq/lore",
            context_bundle: { secret: "kept off the wire" },
          },
        ],
      });
      const res = await get("/api/repo-tasks?repo=re-cinq/lore&limit=5", pool);

      expect({
        result: res.result,
        params: pool.query.mock.calls[0][1],
      }).toEqual({
        result: {
          tasks: [{ id: "t1", task_type: "review", status: "merged" }],
        },
        params: ["re-cinq/lore", 5],
      });
    });

    it("answers 500 when the task read fails for a reason other than a missing table", async () => {
      const pool = makePool();

      pool.query.mockRejectedValue(
        Object.assign(new Error("connection reset"), { code: "08006" }),
      );

      expect(
        (await get("/api/repo-tasks?repo=re-cinq/lore", pool)).statusCode,
      ).toBe(500);
    });

    it("requires a repo", async () => {
      expect((await get("/api/repo-tasks")).statusCode).toBe(400);
    });

    it("returns an empty task list rather than 500 when the table is absent", async () => {
      const pool = makePool();

      pool.query.mockRejectedValue(
        Object.assign(new Error("nope"), { code: "42P01" }),
      );

      expect(
        (await get("/api/repo-tasks?repo=re-cinq/lore", pool)).result,
      ).toEqual({ tasks: [] });
    });
  });

  describe("GET /api/task-stats", () => {
    it("returns the org-wide totals", async () => {
      const pool = makePool();

      pool.query.mockResolvedValue({ rows: [{ total: 90, today: 4 }] });

      expect((await get("/api/task-stats", pool)).result).toEqual({
        total: 90,
        today: 4,
      });
    });
  });

  describe("GET /api/agent-activity", () => {
    it("returns the per-agent aggregates org-wide", async () => {
      const pool = makePool();
      const agents = [{ agent_id: "a1", task_count: 3 }];

      pool.query.mockResolvedValue({ rows: agents });
      const res = await get("/api/agent-activity", pool);

      expect(res.result).toEqual({ agents });
      expect(pool.query.mock.calls[0][1]).toEqual([]);
    });

    it("scopes the aggregates to a repo when one is named", async () => {
      const pool = makePool();

      pool.query.mockResolvedValue({ rows: [] });
      await get("/api/agent-activity?repo=re-cinq/lore", pool);

      expect(pool.query.mock.calls[0][0]).toContain("t.target_repo = $1");
      expect(pool.query.mock.calls[0][1]).toEqual(["re-cinq/lore"]);
    });
  });

  describe("GET /api/agent-activity readable repos", () => {
    // eslint-disable-next-line re-lint/max-comment-lines
    // lore:validates specs/github-decides-repo-access/spec.md#SC-018
    it("limits agent activity to the repositories a signed-in person can read", async () => {
      const pool = makePool();

      pool.query.mockResolvedValue({ rows: [] });
      const res = await buildServer(() => pool as never).inject({
        method: "GET",
        url: "/api/agent-activity",
        auth: {
          strategy: "bearer-scope",
          credentials: { scope: ["read"], user: { repos: ["Acme/A"] } },
        },
      });

      expect(res.statusCode).toBe(200);
      const [sql, params] = pool.query.mock.calls[0];

      expect({
        taskSide: sql.includes("lower(t.target_repo) = ANY($1)"),
        memorySide: sql.includes("lower(repo) = ANY($1)"),
        params,
      }).toEqual({ taskSide: true, memorySide: true, params: [["acme/a"]] });
    });
  });

  describe("GET /api/tasks/{id}/runtime", () => {
    it("returns the task's events and llm calls", async () => {
      const pool = makePool();

      pool.query
        .mockResolvedValueOnce({ rows: [{ to_status: "pending" }] })
        .mockResolvedValueOnce({ rows: [{ model: "claude" }] });

      expect((await get("/api/tasks/t1/runtime", pool)).result).toEqual({
        events: [{ to_status: "pending" }],
        llm_calls: [{ model: "claude" }],
      });
    });
  });

  describe("GET /api/audit-log", () => {
    it("returns a repo's entries filtered to the named event types", async () => {
      const pool = makePool();
      const entries = [{ event_type: "auto_merge_decision" }];

      pool.query.mockResolvedValue({ rows: entries });
      const res = await get(
        "/api/audit-log?repo=re-cinq/lore&event_types=auto_merge_decision,escalation_issued",
        pool,
      );

      expect(res.result).toEqual({ entries });
      expect(pool.query.mock.calls[0][1]).toEqual([
        "re-cinq/lore",
        ["auto_merge_decision", "escalation_issued"],
        25,
      ]);
    });

    it("returns an empty entry list rather than 500 when the table is absent", async () => {
      const pool = makePool();

      pool.query.mockRejectedValue(
        Object.assign(new Error("nope"), { code: "42P01" }),
      );

      expect(
        (await get("/api/audit-log?repo=re-cinq/lore&event_types=x", pool))
          .result,
      ).toEqual({ entries: [] });
    });
  });
});
