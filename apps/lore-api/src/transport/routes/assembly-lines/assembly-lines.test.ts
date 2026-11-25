import Hapi from "@hapi/hapi";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { InMemoryAssemblyRuns } from "@re-cinq/lore-shared/project/assembly-runs/assembly-runs-memory.js";
import type { RunGraph } from "@re-cinq/lore-shared/project/assembly-runs/run-graph.js";
import { buildServer } from "../../../app/build-server.js";
import {
  makePool,
  useRateLimitSafeClock,
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { floorBackedRuns } from "../../../work/floor/floor-backed-runs.js";
import { assemblyLineRoutes } from "./assembly-lines.js";

const originalEnv = { ...process.env };

const undefinedTable = () =>
  Object.assign(new Error("relation does not exist"), { code: "42P01" });

const GRAPH: RunGraph = {
  name: "code-review",
  entry: "review",
  exit: "done",
  nodes: [
    {
      id: "review",
      type: "agent",
      station: "code-review",
      station_inherited: false,
    },
  ],
  edges: [],
};

function failReadsButRecordTokenUse(pool: ReturnType<typeof makePool>) {
  pool.query.mockImplementation(async (sql: unknown) => {
    if (String(sql).includes("shared_token_uses")) {
      return { rows: [] };
    }
    throw undefinedTable();
  });
}

function sqlOfRouteRead(pool: ReturnType<typeof makePool>): string {
  const call = pool.query.mock.calls.find(
    ([sql]) => !String(sql).includes("shared_token_uses"),
  );

  return String(call?.[0]);
}

describe("assembly-line reads", () => {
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

  async function servePort(runs: InMemoryAssemblyRuns, pool = makePool()) {
    const server = Hapi.server();

    server.auth.scheme("stub", () => ({
      authenticate: (_r, h) => h.authenticated({ credentials: {} }),
    }));
    server.auth.strategy("bearer-scope", "stub");
    server.auth.default("bearer-scope");
    pool.query.mockResolvedValue({ rows: [] });
    server.route(assemblyLineRoutes(() => pool as never, runs));

    return server;
  }

  describe("both path spellings are served", () => {
    it.each([
      ["/api/assembly-runs", "/api/assembly-lines"],
      ["/api/assembly-runs/run-1", "/api/assembly-lines/run-1"],
      ["/api/assembly-runs/run-1/nodes", "/api/assembly-lines/run-1/nodes"],
      [
        "/api/assembly-runs/run-1/token-usage",
        "/api/assembly-lines/run-1/token-usage",
      ],
    ])(
      "serves %s and its pre-rename alias %s alike",
      async (canonical, legacy) => {
        expect((await get(canonical)).statusCode).toBe(
          (await get(legacy)).statusCode,
        );
      },
    );
  });

  describe("GET /api/assembly-lines", () => {
    it("returns 503 when pool is null", async () => {
      expect((await get("/api/assembly-lines", null)).statusCode).toBe(503);
    });

    it("returns the run rows", async () => {
      const runs = new InMemoryAssemblyRuns();
      const id = await runs.start({
        blueprintName: "code-review",
        repo: "re-cinq/lore",
      });
      const server = await servePort(runs);

      const res = await server.inject("/api/assembly-lines");

      expect(res.statusCode).toBe(200);
      expect((res.result as { runs: unknown[] }).runs).toMatchObject([
        { id, blueprint_name: "code-review", repo: "re-cinq/lore" },
      ]);
    });

    it("narrows by status, repo, blueprint and subject together", async () => {
      const runs = new InMemoryAssemblyRuns();
      const wanted = await runs.start({
        blueprintName: "code-review",
        repo: "re-cinq/lore",
        subjectKey: "feature:one",
      });

      await runs.markRunning(wanted);
      await runs.start({
        blueprintName: "implementation",
        repo: "re-cinq/lore",
      });
      await runs.start({ blueprintName: "code-review", repo: "re-cinq/other" });
      const server = await servePort(runs);

      const res = await server.inject(
        "/api/assembly-lines?status=running&repo=re-cinq/lore&blueprint=code-review&subject_key=feature:one&limit=5",
      );

      expect(
        (res.result as { runs: Array<{ id: string }> }).runs.map((r) => r.id),
      ).toEqual([wanted]);
    });

    it("narrows to one blueprint on its own, which nothing could ask for before", async () => {
      const runs = new InMemoryAssemblyRuns();
      const wanted = await runs.start({
        blueprintName: "code-review",
        repo: "re-cinq/lore",
      });

      await runs.start({
        blueprintName: "implementation",
        repo: "re-cinq/lore",
      });
      const server = await servePort(runs);

      const res = await server.inject(
        "/api/assembly-lines?blueprint=code-review",
      );

      expect(
        (res.result as { runs: Array<{ id: string }> }).runs.map((r) => r.id),
      ).toEqual([wanted]);
    });

    it("caps an unfiltered browse at fifty runs", async () => {
      const runs = new InMemoryAssemblyRuns();

      for (let i = 0; i < 51; i++) {
        await runs.start({
          blueprintName: "code-review",
          repo: "re-cinq/lore",
        });
      }
      const server = await servePort(runs);

      const res = await server.inject("/api/assembly-lines");

      expect((res.result as { runs: unknown[] }).runs).toHaveLength(50);
    });

    it("returns the newest run for a task when task_id is given", async () => {
      const runs = new InMemoryAssemblyRuns();

      await runs.start({
        blueprintName: "code-review",
        repo: "re-cinq/lore",
        taskId: "11111111-1111-4111-8111-111111111111",
      });
      const server = await servePort(runs);

      const res = await server.inject(
        "/api/assembly-lines?task_id=11111111-1111-4111-8111-111111111111&limit=1",
      );

      expect((res.result as { runs: unknown[] }).runs).toHaveLength(1);
    });

    it("returns the floor's run for a task Postgres holds no run of", async () => {
      const floor = new InMemoryAssemblyRuns();
      const taskId = "22222222-2222-4222-8222-222222222222";
      const runId = await floor.start({
        blueprintName: "onboard",
        repo: "re-cinq/lore",
        taskId,
      });
      const server = await servePort(
        floorBackedRuns(new InMemoryAssemblyRuns(), floor),
      );

      const res = await server.inject(
        `/api/assembly-runs?task_id=${taskId}&limit=1`,
      );

      expect(res.result).toMatchObject({ runs: [{ id: runId }] });
    });

    it("carries each visit's recorded input, and null for a visit that predates it", async () => {
      const runs = new InMemoryAssemblyRuns();
      const id = await runs.start({
        blueprintName: "code-review",
        repo: "re-cinq/lore",
      });

      await runs.ensureStationRun({
        assemblyRunId: id,
        nodeId: "review",
        iteration: 1,
        input: {
          description: "review it",
          prompt: "you are a reviewer",
          params: null,
          repo: "re-cinq/lore",
          ref: "feat/x",
        },
      });
      await runs.ensureStationRun({
        assemblyRunId: id,
        nodeId: "done",
        iteration: 1,
      });
      const server = await servePort(runs);

      const res = await server.inject(`/api/assembly-lines/${id}/nodes`);
      const nodes = (res.result as { nodes: Array<{ input: unknown }> }).nodes;

      expect(nodes[0].input).toMatchObject({
        description: "review it",
        prompt: "you are a reviewer",
      });
      expect(nodes[1].input).toBeNull();
      expect(res.statusCode).toBe(200);
    });

    it("returns an empty run list on a pre-0025 database", async () => {
      const pool = makePool();

      failReadsButRecordTokenUse(pool);
      const res = await get("/api/assembly-lines", pool);

      expect(res.statusCode).toBe(200);
      expect(res.result).toEqual({ runs: [] });
    });

    it("browse rows skip the graph clone nothing in a table reads", async () => {
      const runs = new InMemoryAssemblyRuns();
      const id = await runs.start({
        blueprintName: "code-review",
        repo: "re-cinq/lore",
      });

      await runs.stampBlueprint(id, "hash", GRAPH);
      const server = await servePort(runs);

      const res = await server.inject("/api/assembly-lines?repo=re-cinq/lore");

      expect((res.result as { runs: object[] }).runs[0]).not.toHaveProperty(
        "graph",
      );
    });

    it("by-task rows keep the graph (the wizard draws it)", async () => {
      const runs = new InMemoryAssemblyRuns();
      const taskId = "22222222-2222-4222-8222-222222222222";
      const id = await runs.start({
        blueprintName: "code-review",
        repo: "re-cinq/lore",
        taskId,
      });

      await runs.stampBlueprint(id, "hash", GRAPH);
      const server = await servePort(runs);

      const res = await server.inject(`/api/assembly-lines?task_id=${taskId}`);

      expect(
        (res.result as { runs: Array<{ graph: RunGraph }> }).runs[0].graph,
      ).toMatchObject({ name: "code-review" });
    });

    it("the cost lateral reads llm_calls.assembly_line_id — the column that exists (0040 kept the pre-rename spelling)", async () => {
      const runs = new InMemoryAssemblyRuns();

      await runs.start({ blueprintName: "code-review", repo: "re-cinq/lore" });
      const pool = makePool();
      const server = await servePort(runs, pool);

      await server.inject("/api/assembly-lines");

      expect(sqlOfRouteRead(pool)).toContain("lc.assembly_line_id");
      expect(sqlOfRouteRead(pool)).not.toContain("lc.assembly_run_id");
    });

    it("maps the enrichment row onto the run it belongs to", async () => {
      const runs = new InMemoryAssemblyRuns();
      const id = await runs.start({
        blueprintName: "code-review",
        repo: "re-cinq/lore",
        taskId: "task-1",
        args: { pr_number: 42 },
      });
      const pool = makePool();
      const server = await servePort(runs, pool);

      pool.query.mockResolvedValue({
        rows: [
          {
            id,
            pr_url: "https://github.com/re-cinq/lore/pull/42",
            task_pr_number: 42,
            issue_url: "https://github.com/re-cinq/lore/issues/41",
            issue_number: 41,
            created_by: "gedaiu",
            cost_usd: 1.25,
          },
        ],
      });

      const res = await server.inject("/api/assembly-lines");

      expect((res.result as { runs: object[] }).runs[0]).toMatchObject({
        id,
        pr_url: "https://github.com/re-cinq/lore/pull/42",
        task_pr_number: 42,
        issue_url: "https://github.com/re-cinq/lore/issues/41",
        issue_number: 41,
        created_by: "gedaiu",
        cost_usd: 1.25,
        args_pr_number: 42,
      });
    });

    it("serves the spec plan's summary from args, whether the pod wrote it as JSON text or an object, and null without one", async () => {
      const runs = new InMemoryAssemblyRuns();
      const question =
        "CHANGES REQUESTED. Should spec-writing proceed on the SQL-cron scope?";

      await runs.start({
        blueprintName: "feature-planning",
        repo: "re-cinq/lore",
        args: { spec_plan: JSON.stringify({ summary: question }) },
      });
      await runs.start({
        blueprintName: "feature-planning",
        repo: "re-cinq/lore",
        args: { spec_plan: { summary: question } },
      });
      await runs.start({
        blueprintName: "feature-planning",
        repo: "re-cinq/lore",
      });
      const server = await servePort(runs, makePool());

      const res = await server.inject("/api/assembly-lines");

      expect(
        (res.result as { runs: { spec_plan_summary: string | null }[] }).runs
          .map((run) => run.spec_plan_summary)
          .sort(),
      ).toEqual([question, question, null].sort());
    });

    it("falls back to args.actor when the task row names no author", async () => {
      const runs = new InMemoryAssemblyRuns();

      await runs.start({
        blueprintName: "code-review",
        repo: "re-cinq/lore",
        args: { actor: "lore-agent" },
      });
      const pool = makePool();
      const server = await servePort(runs, pool);

      const res = await server.inject("/api/assembly-lines");

      expect((res.result as { runs: object[] }).runs[0]).toMatchObject({
        created_by: "lore-agent",
        cost_usd: null,
        pr_url: null,
        issue_url: null,
        issue_number: null,
      });
    });

    it.each([
      ["an explicit null", null, null],
      ["an empty string", "", null],
      ["a non-numeric string", "not-a-pr", null],
      ["a numeric string", "42", 42],
      ["a number", 7, 7],
    ])(
      "answers args_pr_number null for %s, not the finite-0 a bare Number() coercion would serve as PR #0",
      async (_case, prNumber, expected) => {
        const runs = new InMemoryAssemblyRuns();

        await runs.start({
          blueprintName: "code-review",
          repo: "re-cinq/lore",
          args: { pr_number: prNumber },
        });
        const server = await servePort(runs);

        const res = await server.inject("/api/assembly-lines");

        expect((res.result as { runs: object[] }).runs[0]).toMatchObject({
          args_pr_number: expected,
        });
      },
    );

    it("rows carry definition_name for the pre-rename web-ui behind the alias", async () => {
      const runs = new InMemoryAssemblyRuns();

      await runs.start({ blueprintName: "code-review", repo: "re-cinq/lore" });
      const server = await servePort(runs);

      const res = await server.inject("/api/assembly-lines");

      expect((res.result as { runs: object[] }).runs[0]).toMatchObject({
        blueprint_name: "code-review",
        definition_name: "code-review",
      });
    });

    it("lists the Postgres run and not the floor's for engine=lore, both without it", async () => {
      let tick = 0;
      const clock = () => new Date(Date.UTC(2026, 9, 3, 12, 0, tick++));
      const local = new InMemoryAssemblyRuns(clock);
      const floorBacked = new InMemoryAssemblyRuns(clock);

      await local.start({ blueprintName: "local-1", repo: "re-cinq/lore" });
      await floorBacked.start({
        blueprintName: "local-1",
        repo: "re-cinq/lore",
      });
      await floorBacked.start({
        blueprintName: "floor-1",
        repo: "re-cinq/lore",
      });
      const pool = makePool();
      const server = Hapi.server();

      server.auth.scheme("stub", () => ({
        authenticate: (_r, h) => h.authenticated({ credentials: {} }),
      }));
      server.auth.strategy("bearer-scope", "stub");
      server.auth.default("bearer-scope");
      pool.query.mockResolvedValue({ rows: [] });
      server.route(assemblyLineRoutes(() => pool as never, floorBacked, local));
      const names = async (url: string) =>
        (
          (await server.inject(url)).result as {
            runs: Array<{ blueprint_name: string }>;
          }
        ).runs.map((run) => run.blueprint_name);

      expect({
        withEngine: await names(
          "/api/assembly-runs?repo=re-cinq/lore&engine=lore",
        ),
        without: await names("/api/assembly-runs?repo=re-cinq/lore"),
      }).toEqual({
        withEngine: ["local-1"],
        without: ["floor-1", "local-1"],
      });
    });
  });

  describe("GET /api/assembly-runs readable repos", () => {
    // eslint-disable-next-line re-lint/max-comment-lines
    // lore:validates specs/github-decides-repo-access/spec.md#SC-018
    it("lists only runs of repositories the signed-in person can read", async () => {
      const runs = new InMemoryAssemblyRuns();

      await runs.start({ blueprintName: "code-review", repo: "other/b" });
      const pool = makePool();
      const server = Hapi.server();

      server.auth.scheme("stub", () => ({
        authenticate: (_r, h) =>
          h.authenticated({
            credentials: { scope: ["read"], user: { repos: ["acme/a"] } },
          }),
      }));
      server.auth.strategy("bearer-scope", "stub");
      server.auth.default("bearer-scope");
      pool.query.mockResolvedValue({ rows: [] });
      server.route(assemblyLineRoutes(() => pool as never, runs));

      const visible = await runs.start({
        blueprintName: "code-review",
        repo: "Acme/A",
      });
      const res = await server.inject("/api/assembly-runs");

      expect(
        (res.result as { runs: Array<{ id: string }> }).runs.map((r) => r.id),
      ).toEqual([visible]);
    });
  });

  describe("GET /api/assembly-lines/{id}", () => {
    it("carries the graph clone and the definition_name alias", async () => {
      const runs = new InMemoryAssemblyRuns();
      const id = await runs.start({
        blueprintName: "code-review",
        repo: "re-cinq/lore",
      });

      await runs.stampBlueprint(id, "hash", GRAPH);
      const server = await servePort(runs);

      const res = await server.inject(`/api/assembly-lines/${id}`);

      expect(res.result).toMatchObject({
        definition_name: "code-review",
        graph: { name: "code-review" },
      });
    });

    it("returns the run", async () => {
      const runs = new InMemoryAssemblyRuns();
      const id = await runs.start({
        blueprintName: "code-review",
        repo: "re-cinq/lore",
      });
      const server = await servePort(runs);

      expect(
        (await server.inject(`/api/assembly-lines/${id}`)).result,
      ).toMatchObject({ id });
    });

    it("returns 404 for an id no run holds", async () => {
      const server = await servePort(new InMemoryAssemblyRuns());

      expect((await server.inject("/api/assembly-lines/gone")).statusCode).toBe(
        404,
      );
    });

    it("returns 404 rather than 500 on a pre-0025 database", async () => {
      const pool = makePool();

      failReadsButRecordTokenUse(pool);

      expect((await get("/api/assembly-lines/run-1", pool)).statusCode).toBe(
        404,
      );
    });
  });

  describe("GET /api/assembly-lines/{id}/nodes", () => {
    it("returns the node rows in visit order", async () => {
      const runs = new InMemoryAssemblyRuns();
      const id = await runs.start({
        blueprintName: "code-review",
        repo: "re-cinq/lore",
      });

      await runs.ensureStationRun({
        assemblyRunId: id,
        nodeId: "review",
        iteration: 1,
      });
      await runs.ensureStationRun({
        assemblyRunId: id,
        nodeId: "done",
        iteration: 1,
      });
      const server = await servePort(runs);

      const res = await server.inject(`/api/assembly-lines/${id}/nodes`);

      expect(
        (res.result as { nodes: Array<{ node_id: string }> }).nodes.map(
          (n) => n.node_id,
        ),
      ).toEqual(["review", "done"]);
    });

    it("each node row carries its station_run_id — the visit's identity (FR6.39)", async () => {
      const runs = new InMemoryAssemblyRuns();
      const id = await runs.start({
        blueprintName: "code-review",
        repo: "re-cinq/lore",
      });
      const { stationRunId } = await runs.ensureStationRun({
        assemblyRunId: id,
        nodeId: "review",
        iteration: 1,
      });
      const server = await servePort(runs);

      const res = await server.inject(`/api/assembly-lines/${id}/nodes`);

      expect((res.result as { nodes: object[] }).nodes[0]).toMatchObject({
        station_run_id: stationRunId,
      });
    });

    it("returns an empty node list on a pre-0025 database", async () => {
      const pool = makePool();

      failReadsButRecordTokenUse(pool);

      expect(
        (await get("/api/assembly-lines/run-1/nodes", pool)).result,
      ).toEqual({ nodes: [] });
    });
  });

  describe("GET /api/assembly-lines/{id}/token-usage", () => {
    it("sums the usage scalars across the run's turns, reading the pre-rename assembly_line_id column (0040)", async () => {
      const pool = makePool();
      const usage = {
        input_tokens: 10,
        output_tokens: 4,
        cache_creation_tokens: 0,
        cache_read_tokens: 2,
      };

      pool.query.mockResolvedValue({ rows: [usage] });
      const res = await get("/api/assembly-lines/run-1/token-usage", pool);

      expect(res.result).toEqual({ usage });
      expect(sqlOfRouteRead(pool)).toContain("WHERE assembly_line_id = $1");
    });

    it("answers a null usage when the run has reported no turns yet", async () => {
      const pool = makePool();

      pool.query.mockResolvedValue({ rows: [] });

      expect(
        (await get("/api/assembly-lines/run-1/token-usage", pool)).result,
      ).toEqual({ usage: null });
    });

    it("answers a null usage rather than 500 on a pre-0037 database", async () => {
      const pool = makePool();

      failReadsButRecordTokenUse(pool);

      expect(
        (await get("/api/assembly-lines/run-1/token-usage", pool)).result,
      ).toEqual({ usage: null });
    });
  });
});
