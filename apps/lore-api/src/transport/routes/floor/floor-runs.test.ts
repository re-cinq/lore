import Hapi from "@hapi/hapi";
import { describe, expect, it } from "vitest";
import { floorRunsRoute, type FloorRunPageOf } from "./floor-runs.js";

const alwaysOnboarded = async () => true;

function serve(
  pageOf: FloorRunPageOf,
  isOnboarded: (repo: string) => Promise<boolean> = alwaysOnboarded,
  credentials: object = {},
) {
  const server = Hapi.server();

  server.auth.scheme("stub", () => ({
    authenticate: (_r, h) => h.authenticated({ credentials }),
  }));
  server.auth.strategy("bearer-scope", "stub");
  server.auth.default("bearer-scope");
  server.route(floorRunsRoute(pageOf, isOnboarded));

  return server;
}

describe("GET /api/floor-runs", () => {
  it("asks for the failed runs after page-2, ten of them, and answers the page", async () => {
    const asked: unknown[] = [];
    const server = serve(async (query) => {
      asked.push(query);

      return { runs: [], next_cursor: "page-3" };
    });
    const res = await server.inject(
      "/api/floor-runs?status=failed&cursor=page-2&limit=10",
    );

    expect({ status: res.statusCode, body: res.result, asked }).toEqual({
      status: 200,
      body: { runs: [], next_cursor: "page-3" },
      asked: [{ status: "failed", cursor: "page-2", limit: 10 }],
    });
  });

  it("asks for the code-review runs of re-cinq/lore when the query names a line", async () => {
    const asked: unknown[] = [];
    const server = serve(async (query) => {
      asked.push(query);

      return { runs: [], next_cursor: null };
    });

    await server.inject("/api/floor-runs?repo=re-cinq/lore&line=code-review");

    expect(asked).toEqual([{ repo: "re-cinq/lore", line: "code-review" }]);
  });

  it("asks for the running runs of re-cinq/lore and refuses 400 a repo that is not owner/name", async () => {
    const asked: unknown[] = [];
    const server = serve(async (query) => {
      asked.push(query);

      return { runs: [], next_cursor: null };
    });
    const first = await server.inject(
      "/api/floor-runs?repo=re-cinq/lore&status=running",
    );
    const second = await server.inject("/api/floor-runs?repo=not-a-repo");

    expect({
      statuses: [first.statusCode, second.statusCode],
      asked,
    }).toEqual({
      statuses: [200, 400],
      asked: [{ repo: "re-cinq/lore", status: "running" }],
    });
  });

  it("asks for the open handover runs and answers the page with the start items of each run, given startItems=true", async () => {
    const asked: unknown[] = [];
    const page = {
      runs: [
        {
          id: "run-1",
          startItems: { task_id: { kind: "value", ref: "task-7", by: "lore" } },
        },
      ],
      next_cursor: null,
    };
    const server = serve(async (query) => {
      asked.push(query);

      return page as never;
    });
    const res = await server.inject(
      "/api/floor-runs?open=true&line=handover&startItems=true",
    );

    expect({ status: res.statusCode, body: res.result, asked }).toEqual({
      status: 200,
      body: page,
      asked: [{ open: true, line: "handover" }],
    });
  });

  it("answers run-1 without its start items when startItems is not asked, as a client of an earlier release expects", async () => {
    const server = serve(
      async () =>
        ({
          runs: [
            {
              id: "run-1",
              startItems: {
                task_id: { kind: "value", ref: "task-7", by: "lore" },
              },
            },
          ],
          next_cursor: null,
        }) as never,
    );
    const res = await server.inject("/api/floor-runs?line=handover");

    expect({ status: res.statusCode, body: res.result }).toEqual({
      status: 200,
      body: { runs: [{ id: "run-1" }], next_cursor: null },
    });
  });

  it("refuses 400 startItems=false", async () => {
    const server = serve(async () => ({ runs: [], next_cursor: null }));
    const res = await server.inject("/api/floor-runs?startItems=false");

    expect(res.statusCode).toBe(400);
  });

  it("refuses 400 open=true with a status, and open=false, asking the reader nothing", async () => {
    const asked: unknown[] = [];
    const server = serve(async (query) => {
      asked.push(query);

      return { runs: [], next_cursor: null };
    });
    const withStatus = await server.inject(
      "/api/floor-runs?open=true&status=running",
    );
    const openFalse = await server.inject("/api/floor-runs?open=false");

    expect({
      statuses: [withStatus.statusCode, openFalse.statusCode],
      asked,
    }).toEqual({ statuses: [400, 400], asked: [] });
  });

  it("lists only runs of repositories the signed-in person can read", async () => {
    const server = Hapi.server();

    server.auth.scheme("stub", () => ({
      authenticate: (_r, h) =>
        h.authenticated({
          credentials: { scope: ["read"], user: { repos: ["acme/a"] } },
        }),
    }));
    server.auth.strategy("bearer-scope", "stub");
    server.auth.default("bearer-scope");
    server.route(
      floorRunsRoute(
        async () => ({
          runs: [
            { id: "run-a", repo: "Acme/A" },
            { id: "run-b", repo: "other/b" },
          ] as never,
          next_cursor: null,
        }),
        alwaysOnboarded,
      ),
    );
    const res = await server.inject("/api/floor-runs");

    expect(
      (res.result as { runs: Array<{ id: string }> }).runs.map((r) => r.id),
    ).toEqual(["run-a"]);
  });

  describe("for a service token", () => {
    const page = async () => ({
      runs: [
        { id: "run-a", repo: "acme/a" },
        { id: "run-a2", repo: "acme/a" },
        { id: "run-b", repo: "acme/b" },
      ] as never,
      next_cursor: null,
    });
    const onboardedA = (asked: string[]) => async (repo: string) => {
      asked.push(repo);

      return repo === "acme/a";
    };

    it("keeps only the runs of onboarded acme/a, asking once per distinct repository, for a minted token", async () => {
      const asked: string[] = [];
      const server = serve(page, onboardedA(asked), {
        scope: ["read"],
        user: null,
        minted: true,
      });
      const res = await server.inject("/api/floor-runs");

      expect({
        ids: (res.result as { runs: Array<{ id: string }> }).runs.map(
          (run) => run.id,
        ),
        asked: [...asked].sort(),
      }).toEqual({ ids: ["run-a", "run-a2"], asked: ["acme/a", "acme/b"] });
    });

    it("keeps the runs of acme/a and acme/b for a service token that is not minted, asking nothing", async () => {
      const asked: string[] = [];
      const server = serve(page, onboardedA(asked), {
        scope: ["read"],
        user: null,
      });
      const res = await server.inject("/api/floor-runs");

      expect({
        ids: (res.result as { runs: Array<{ id: string }> }).runs.map(
          (run) => run.id,
        ),
        asked,
      }).toEqual({ ids: ["run-a", "run-a2", "run-b"], asked: [] });
    });
  });
});
