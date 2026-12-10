import { describe, it, expect, vi, afterEach } from "vitest";
import { createHash } from "node:crypto";
import Hapi from "@hapi/hapi";
import { makePool } from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { bearerScope, registerBearerScope } from "./bearer-scope.js";
import { onboardedRunLevel, registerRunRepoGuard } from "./run-repo-guard.js";

const LEGACY = "legacy-service-token";

const RUN_REPOS: Record<string, string> = {
  r1: "re-cinq/lore",
  "run-acme": "acme/app",
  "run-secret": "other/secret",
};

function lore(onboardedRepos: string[] | null = null) {
  const pool = makePool();
  const server = Hapi.server();
  const asked: string[] = [];
  const askedOnboarded: string[] = [];
  const answered: string[] = [];

  process.env.LORE_INGEST_TOKEN = LEGACY;
  pool.query.mockImplementation(async (_sql: string, [hash]: string[]) => ({
    rows: [personRow(hash)],
  }));
  registerBearerScope(server, () => pool as never);
  registerRunRepoGuard(
    server,
    async (runId) => {
      asked.push(runId);

      return RUN_REPOS[runId] ?? null;
    },
    async (repo) => {
      askedOnboarded.push(repo);

      return (onboardedRepos ?? []).includes(repo);
    },
  );

  if (onboardedRepos) {
    server.route({
      method: "GET",
      path: "/api/assembly-runs/{id}/visits",
      options: { ...bearerScope("read"), ...onboardedRunLevel("read") },
      handler: () => ({ visits: [] }),
    });
    server.route({
      method: "POST",
      path: "/api/assembly-runs/{id}/visits/{visitId}/answer",
      options: { ...bearerScope("write"), ...onboardedRunLevel("write") },
      handler: (request) => {
        answered.push(request.params.id);

        return {};
      },
    });
  }
  server.route([
    {
      method: "GET",
      path: "/api/assembly-runs/{id}/events",
      options: bearerScope("read"),
      handler: () => ({ events: [] }),
    },
    {
      method: "GET",
      path: "/api/assembly-lines/{id}/nodes",
      options: bearerScope("read"),
      handler: () => ({ nodes: [] }),
    },
    {
      method: "GET",
      path: "/api/assembly-runs",
      options: bearerScope("read"),
      handler: () => ({ runs: [] }),
    },
  ]);

  return {
    asked,
    askedOnboarded,
    answered,
    post: (url: string, token: string) =>
      server.inject({
        method: "POST",
        url,
        headers: { authorization: `Bearer ${token}` },
        payload: {},
      }),
    get: (url: string, token: string) =>
      server.inject({ url, headers: { authorization: `Bearer ${token}` } }),
  };
}

function personRow(hash: string) {
  if (hash === MINTED_HASH || hash === MINTED_WRITE_HASH) {
    const scopes = hash === MINTED_HASH ? ["read"] : ["read", "write"];

    return { scopes, kind: "service", login: null, repos: [] };
  }
  const repos = hash === ANA_HASH ? ["re-cinq/lore"] : ["x/y"];

  return {
    scopes: ["read"],
    kind: "user",
    github_id: "4242",
    login: "person",
    repos,
    startedAt: new Date("2026-10-28T10:00:00Z"),
    expiresAt: null,
  };
}

const MINTED_HASH = createHash("sha256").update("minted-token").digest("hex");
const MINTED_WRITE_HASH = createHash("sha256")
  .update("minted-write-token")
  .digest("hex");
const ANA_HASH = createHash("sha256").update("ana-session").digest("hex");

const VISITS_ROUTE = "GET /api/assembly-runs/{id}/visits";
const ANSWER_URL = (runId: string) =>
  `/api/assembly-runs/${runId}/visits/v-1/answer`;

describe("the run repo guard", () => {
  afterEach(() => vi.restoreAllMocks());

  it("refuses Ben the events of a run in a repo outside his list with 403", async () => {
    const res = await lore().get("/api/assembly-runs/r1/events", "ben-session");

    expect({ status: res.statusCode, body: JSON.parse(res.payload) }).toEqual({
      status: 403,
      body: { error: "repository not allowed" },
    });
  });

  it("refuses Ben run r1's nodes under the older /api/assembly-lines spelling with 403", async () => {
    const res = await lore().get("/api/assembly-lines/r1/nodes", "ben-session");

    expect(res.statusCode).toBe(403);
  });

  it("answers Ana the events of a run in re-cinq/lore", async () => {
    const res = await lore().get("/api/assembly-runs/r1/events", "ana-session");

    expect(res.statusCode).toBe(200);
  });

  it("lets a service token read any run", async () => {
    const { get, asked } = lore();
    const res = await get("/api/assembly-runs/r1/events", LEGACY);

    expect({ status: res.statusCode, asked }).toEqual({
      status: 200,
      asked: [],
    });
  });

  it("answers 404 to a person asking for an unknown run", async () => {
    const res = await lore().get(
      "/api/assembly-runs/nope/events",
      "ana-session",
    );

    expect(res.statusCode).toBe(404);
  });

  it("lets a person list runs without naming one", async () => {
    const res = await lore().get("/api/assembly-runs", "ben-session");

    expect(res.statusCode).toBe(200);
  });

  it("answers a minted token the visits of run-acme, asking whether acme/app is onboarded", async () => {
    const { get, askedOnboarded } = lore(["acme/app"]);
    const res = await get("/api/assembly-runs/run-acme/visits", "minted-token");

    expect({ status: res.statusCode, askedOnboarded }).toEqual({
      status: 200,
      askedOnboarded: ["acme/app"],
    });
  });

  it("answers a minted token 404 run not found for run-secret in other/secret, which is not onboarded, and runs no handler", async () => {
    const res = await lore(["acme/app"]).get(
      "/api/assembly-runs/run-secret/visits",
      "minted-token",
    );

    expect({ status: res.statusCode, body: JSON.parse(res.payload) }).toEqual({
      status: 404,
      body: { error: "run not found" },
    });
  });

  it("answers a minted token the same 404 run not found for a run no repository is known for", async () => {
    const { get, askedOnboarded } = lore(["acme/app"]);
    const res = await get("/api/assembly-runs/nope/visits", "minted-token");

    expect({
      status: res.statusCode,
      body: JSON.parse(res.payload),
      askedOnboarded,
    }).toEqual({
      status: 404,
      body: { error: "run not found" },
      askedOnboarded: [],
    });
  });

  it("passes a minted token on a run route not marked onboarded with no repository lookup", async () => {
    const { get, asked, askedOnboarded } = lore();
    const res = await get(
      "/api/assembly-runs/run-secret/events",
      "minted-token",
    );

    expect({ status: res.statusCode, asked, askedOnboarded }).toEqual({
      status: 200,
      asked: [],
      askedOnboarded: [],
    });
  });

  it("passes the ingest token on an onboarded run route with no lookup, even for a repository not onboarded", async () => {
    const { get, asked, askedOnboarded } = lore(["acme/app"]);
    const res = await get("/api/assembly-runs/run-secret/visits", LEGACY);

    expect({ status: res.statusCode, asked, askedOnboarded }).toEqual({
      status: 200,
      asked: [],
      askedOnboarded: [],
    });
  });

  it("refuses Ben 403 the visits of r1 on an onboarded run route, without asking whether it is onboarded", async () => {
    const { get, askedOnboarded } = lore(["re-cinq/lore"]);
    const res = await get("/api/assembly-runs/r1/visits", "ben-session");

    expect({ status: res.statusCode, askedOnboarded }).toEqual({
      status: 403,
      askedOnboarded: [],
    });
  });

  it("logs one line `refused 404 repo_not_onboarded` naming the route, not the token or run id, for a minted token on run-secret", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await lore(["acme/app"]).get(
      "/api/assembly-runs/run-secret/visits",
      "minted-token",
    );

    expect(warn.mock.calls).toEqual([
      [`[station-service] refused 404 repo_not_onboarded for ${VISITS_ROUTE}`],
    ]);
  });

  it("logs one line `refused 404 run_not_found` for a minted token on a run no repository is known for", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await lore(["acme/app"]).get(
      "/api/assembly-runs/nope/visits",
      "minted-token",
    );

    expect(warn.mock.calls).toEqual([
      [`[station-service] refused 404 run_not_found for ${VISITS_ROUTE}`],
    ]);
  });

  it("logs no station-service line for Ben refused 403 and for a minted token passing on run-acme", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { get } = lore(["re-cinq/lore", "acme/app"]);

    await get("/api/assembly-runs/r1/visits", "ben-session");
    await get("/api/assembly-runs/run-acme/visits", "minted-token");

    expect(warn.mock.calls).toEqual([]);
  });

  it("answers a read-only minted token 200 on the visits of run-acme and r1, two onboarded repositories", async () => {
    const { get } = lore(["acme/app", "re-cinq/lore"]);
    const statuses = [
      (await get("/api/assembly-runs/run-acme/visits", "minted-token"))
        .statusCode,
      (await get("/api/assembly-runs/r1/visits", "minted-token")).statusCode,
    ];

    expect(statuses).toEqual([200, 200]);
  });

  it("answers a read-only minted token 403 insufficient scope on the answer route and runs no handler", async () => {
    const { post, answered } = lore(["acme/app"]);
    const res = await post(ANSWER_URL("run-acme"), "minted-token");

    expect({
      status: res.statusCode,
      body: JSON.parse(res.payload),
      answered,
    }).toEqual({
      status: 403,
      body: { error: "insufficient scope" },
      answered: [],
    });
  });

  it("lets a minted token holding read and write reach the answer handler for run-acme", async () => {
    const { post, answered } = lore(["acme/app"]);
    const res = await post(ANSWER_URL("run-acme"), "minted-write-token");

    expect({ status: res.statusCode, answered }).toEqual({
      status: 200,
      answered: ["run-acme"],
    });
  });
});
