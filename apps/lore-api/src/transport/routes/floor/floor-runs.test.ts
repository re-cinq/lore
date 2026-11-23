import Hapi from "@hapi/hapi";
import { describe, expect, it } from "vitest";
import { floorRunsRoute, type FloorRunPageOf } from "./floor-runs.js";

function serve(pageOf: FloorRunPageOf) {
  const server = Hapi.server();

  server.auth.scheme("stub", () => ({
    authenticate: (_r, h) => h.authenticated({ credentials: {} }),
  }));
  server.auth.strategy("bearer-scope", "stub");
  server.auth.default("bearer-scope");
  server.route(floorRunsRoute(pageOf));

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
      floorRunsRoute(async () => ({
        runs: [
          { id: "run-a", repo: "Acme/A" },
          { id: "run-b", repo: "other/b" },
        ] as never,
        next_cursor: null,
      })),
    );
    const res = await server.inject("/api/floor-runs");

    expect(
      (res.result as { runs: Array<{ id: string }> }).runs.map((r) => r.id),
    ).toEqual(["run-a"]);
  });
});
