import { describe, expect, it, vi } from "vitest";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { recordedFloor } from "@re-cinq/lore-shared/floor/recorded-floor.js";
import {
  FLOOR_LINE,
  FLOOR_RUN,
  FLOOR_RUN_LOOP,
} from "../../../work/floor/floor-run.fixtures.js";
import Hapi from "@hapi/hapi";
import Boom from "@hapi/boom";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { handleRunNode, runNodeRoute } from "./run-node.js";

const ANSWERS: Record<string, unknown> = {
  "/assembly-runs/run-1": { run: FLOOR_RUN, bag: {} },
  "/assembly-lines/code-review/versions/hash-1": { body: FLOOR_LINE },
  "/assembly-lines/implementation-loop/versions/hash-1": { body: FLOOR_LINE },
  "/events": { id: "event-1" },
  "/events/event-1": { id: "event-1", ackedAt: "2026-10-06T10:00:01.000Z" },
};

function fakePool() {
  return { query: vi.fn().mockResolvedValue({ rows: [] }) };
}

describe("handleRunNode", () => {
  it("answers run_id run-1, not pending, once the floor takes the review node's start", async () => {
    const { floor } = recordedFloor((request) => ANSWERS[request.path]);
    const pool = fakePool();
    const answer = await handleRunNode(
      floor,
      pool as never,
      { runId: "run-1", nodeId: "review", actor: "gedaiu" },
      { pollMs: 250, budgetMs: 250, sleep: () => Promise.resolve() },
    );

    expect(answer).toEqual({ run_id: "run-1", pending: false });
  });

  it("answers 404 when the floor has no run run-9, and touches no task", async () => {
    const { floor } = recordedFloor((request) => ANSWERS[request.path] ?? null);
    const pool = fakePool();

    await expect(
      handleRunNode(
        floor,
        pool as never,
        { runId: "run-9", nodeId: "review", actor: "gedaiu" },
        { pollMs: 250, budgetMs: 250, sleep: () => Promise.resolve() },
      ),
    ).rejects.toMatchObject({
      output: {
        statusCode: 404,
        payload: { error: "the floor has no run run-9" },
      },
    });
    expect(pool.query).not.toHaveBeenCalled();
  });

  it("passes the floor's 500 on reading run-1 through as it came, not as a refusal", async () => {
    const { floor } = recordedFloor(
      () => new Response("floor down", { status: 500 }),
    );

    const failure = await handleRunNode(
      floor,
      fakePool() as never,
      { runId: "run-1", nodeId: "review", actor: "gedaiu" },
      { pollMs: 250, budgetMs: 250, sleep: () => Promise.resolve() },
    ).catch((err: unknown) => err);

    expect({
      floorStatus: (failure as { status?: number }).status,
      refusal: Boom.isBoom(failure),
    }).toEqual({ floorStatus: 500, refusal: false });
  });

  it("touches no pipeline.tasks row for a code-review run (no task_id to revive)", async () => {
    const { floor } = recordedFloor((request) => ANSWERS[request.path]);
    const pool = fakePool();

    await handleRunNode(
      floor,
      pool as never,
      { runId: "run-1", nodeId: "review", actor: "gedaiu" },
      { pollMs: 250, budgetMs: 250, sleep: () => Promise.resolve() },
    );

    expect(pool.query).not.toHaveBeenCalled();
  });

  it("revives the task to running when a loop run carrying a task_id is started by hand", async () => {
    const answers: Record<string, unknown> = {
      ...ANSWERS,
      "/assembly-runs/run-1": { run: FLOOR_RUN_LOOP, bag: {} },
    };
    const { floor } = recordedFloor((request) => answers[request.path]);
    const pool = fakePool();

    await handleRunNode(
      floor,
      pool as never,
      { runId: "run-1", nodeId: "review", actor: "gedaiu" },
      { pollMs: 250, budgetMs: 250, sleep: () => Promise.resolve() },
    );

    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE pipeline.tasks"),
      ["task-158"],
    );
  });

  it("touches no pipeline.tasks row for a loop run with no task_id start item", async () => {
    const noTaskId = {
      ...FLOOR_RUN_LOOP,
      startItems: { repo: FLOOR_RUN_LOOP.startItems.repo },
    };
    const answers: Record<string, unknown> = {
      ...ANSWERS,
      "/assembly-runs/run-1": { run: noTaskId, bag: {} },
    };
    const { floor } = recordedFloor((request) => answers[request.path]);
    const pool = fakePool();

    await handleRunNode(
      floor,
      pool as never,
      { runId: "run-1", nodeId: "review", actor: "gedaiu" },
      { pollMs: 250, budgetMs: 250, sleep: () => Promise.resolve() },
    );

    expect(pool.query).not.toHaveBeenCalled();
  });
});

describe("POST /api/assembly-runs/{id}/nodes/{node}/run", () => {
  it("records ana as the one who ran node review by hand when her session posts no body", async () => {
    const { floor, requests } = recordedFloor(
      (request) => ANSWERS[request.path],
    );
    const pool = {
      query: vi.fn().mockResolvedValue({
        rows: [
          {
            scopes: ["admin"],
            kind: "user",
            github_id: "4242",
            login: "ana",
            repos: [],
            startedAt: new Date("2026-10-28T10:00:00Z"),
            expiresAt: null,
          },
        ],
      }),
    };
    const server = Hapi.server();

    registerBearerScope(server, () => pool as never);
    server.route(
      runNodeRoute(
        () => pool as never,
        () => floor,
      ),
    );

    const res = await server.inject({
      method: "POST",
      url: "/api/assembly-runs/run-1/nodes/review/run",
      headers: { authorization: "Bearer ana-session" },
    });

    expect({
      status: res.statusCode,
      askedBy: requests.filter((r) => r.path === "/events").map((r) => r.body),
    }).toMatchObject({
      status: 202,
      askedBy: [{ payload: { requestedBy: "ana" } }],
    });
  });

  it("answers 400 when a service token posts no requested_by", async () => {
    process.env.LORE_INGEST_TOKEN = "service-token";
    const { floor } = recordedFloor((request) => ANSWERS[request.path]);
    const server = Hapi.server();

    registerBearerScope(server, () => makePool() as never);
    server.route(
      runNodeRoute(
        () => ({}) as never,
        () => floor,
      ),
    );

    const res = await server.inject({
      method: "POST",
      url: "/api/assembly-runs/run-1/nodes/review/run",
      headers: { authorization: "Bearer service-token" },
    });

    expect(res.statusCode).toBe(400);
  });
});
