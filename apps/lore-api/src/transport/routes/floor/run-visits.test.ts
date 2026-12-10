import Hapi from "@hapi/hapi";
import { describe, expect, it } from "vitest";
import { runVisitsRoute, type RunVisitsOf } from "./run-visits.js";

const VISITS = [
  {
    id: "visit-1",
    nodeId: "gate",
    iteration: 1,
    openedAt: "2026-09-30T10:00:00.000Z",
    closedAt: null,
    brief: { needs: { pr: "7" } },
    report: null,
  },
];

function serve(visitsOf: RunVisitsOf) {
  const server = Hapi.server();

  server.auth.scheme("stub", () => ({
    authenticate: (_r, h) => h.authenticated({ credentials: {} }),
  }));
  server.auth.strategy("bearer-scope", "stub");
  server.auth.default("bearer-scope");
  server.route(runVisitsRoute(visitsOf));

  return server;
}

function recording(answer: Awaited<ReturnType<RunVisitsOf>>) {
  const asked: unknown[] = [];
  const visitsOf: RunVisitsOf = async (...args) => {
    asked.push(args);

    return answer;
  };

  return { asked, visitsOf };
}

describe("GET /api/assembly-runs/{id}/visits", () => {
  it("answers run-1's visits of node gate under a visits key, asking for open ones", async () => {
    const { asked, visitsOf } = recording(VISITS);
    const res = await serve(visitsOf).inject(
      "/api/assembly-runs/run-1/visits?node=gate&open=true",
    );

    expect({ status: res.statusCode, body: res.result, asked }).toEqual({
      status: 200,
      body: { visits: VISITS },
      asked: [["run-1", { node: "gate", open: true }]],
    });
  });

  it("asks the reader for node gate alone when open is absent", async () => {
    const { asked, visitsOf } = recording(VISITS);

    await serve(visitsOf).inject("/api/assembly-runs/run-1/visits?node=gate");

    expect(asked).toEqual([["run-1", { node: "gate" }]]);
  });

  it("answers 404 when the reader answers null", async () => {
    const res = await serve(async () => null).inject(
      "/api/assembly-runs/run-1/visits?node=gate",
    );

    expect(res.statusCode).toBe(404);
  });

  it("answers 400 without node and for open maybe, asking the reader nothing", async () => {
    const { asked, visitsOf } = recording(VISITS);
    const server = serve(visitsOf);

    const statuses = [
      (await server.inject("/api/assembly-runs/run-1/visits")).statusCode,
      (
        await server.inject(
          "/api/assembly-runs/run-1/visits?node=gate&open=maybe",
        )
      ).statusCode,
    ];

    expect({ statuses, asked }).toEqual({ statuses: [400, 400], asked: [] });
  });
});
