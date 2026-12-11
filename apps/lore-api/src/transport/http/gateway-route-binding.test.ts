import { beforeEach, describe, expect, it, vi } from "vitest";
import Hapi, { type RouteOptions, type ServerRoute } from "@hapi/hapi";
import type { Principal } from "./auth.js";
import { bearerScope, registerBearerScope } from "./bearer-scope.js";
import { gatewayRoutes } from "./gateway-principal.js";
import { planRouteGuard } from "./plan-route-guard.js";
import { registerRepoGuard, repoLevel } from "./repo-guard.js";
import { RUN_RECORD, registerRunRepoGuard } from "./run-repo-guard.js";
import { floorRunsRoute } from "../routes/floor/floor-runs.js";

const VISITS: Record<string, Principal | undefined> = {
  "acme-read-write": visitOf("acme/app", ["read", "write"]),
  "acme-read": visitOf("acme/app", ["read"]),
  "acme-upper": visitOf("Acme/App", ["read", "write"]),
};

vi.mock("./auth.js", async (original) => ({
  ...(await original<typeof import("./auth.js")>()),
  resolvePrincipal: async (_pool: unknown, bearer: string) =>
    VISITS[bearer] ?? null,
}));

function visitOf(repo: string, scopes: Principal["scopes"]): Principal {
  return {
    scopes,
    user: null,
    tokenHash: null,
    gateway: { run: "run-acme", repo },
  };
}

const RUN_REPOS: Record<string, string | undefined> = {
  "run-acme": "acme/app",
  "run-acme-earlier": "acme/app",
  "run-secret": "other/secret",
};

const PLAN_REPOS: Record<string, string | undefined> = {
  "plan-acme": "acme/app",
  "plan-secret": "other/secret",
};

const ROUTES_BEFORE_THE_TOOL_ROUTES = new Set([
  "GET /api/context",
  "POST /api/context",
  "GET /api/search-context",
  "GET /api/graph",
  "POST /api/memory",
  "POST /api/episode",
  "GET /api/skill-definitions/{name}",
]);

const TOOL_ROUTES = gatewayRoutes().filter(
  (key) => !ROUTES_BEFORE_THE_TOOL_ROUTES.has(key),
);

const UNLISTED_AS_LORE_API_DECLARES_THEM: ServerRoute[] = [
  {
    method: "POST",
    path: "/api/assembly-runs/{id}/nodes/{node}/run",
    options: { ...bearerScope("task"), ...repoLevel("write", RUN_RECORD) },
    handler: () => ({ ok: 1 }),
  },
  {
    method: "POST",
    path: "/api/assembly-runs/{id}/cancel",
    options: { ...bearerScope("write"), ...repoLevel("write", RUN_RECORD) },
    handler: () => ({ ok: 1 }),
  },
  {
    method: "GET",
    path: "/api/versions",
    options: bearerScope("read"),
    handler: () => ({ ok: 1 }),
  },
  {
    method: "GET",
    path: "/api/repos",
    options: bearerScope("read"),
    handler: () => ({ ok: 1 }),
  },
  {
    method: "PUT",
    path: "/api/repos/{owner}/{repo}/settings",
    options: { ...bearerScope("write"), ...repoLevel("admin") },
    handler: () => ({ ok: 1 }),
  },
  {
    method: "POST",
    path: "/api/repos/{owner}/{repo}/tickets/search",
    options: { ...bearerScope("read"), ...repoLevel("read") },
    handler: () => ({ ok: 1 }),
  },
  {
    method: "POST",
    path: "/api/plans/{planId}/approve",
    handler: () => ({ ok: 1 }),
  },
  { method: "POST", path: "/api/plans", handler: () => ({ ok: 1 }) },
];

function lore({ runLookup = true } = {}) {
  const server = Hapi.server();

  registerBearerScope(server, () => null);
  registerRepoGuard(server, { canOpen: async () => true });

  if (runLookup) {
    registerRunRepoGuard(
      server,
      async (runId) => RUN_REPOS[runId] ?? null,
      async () => true,
    );
  }
  server.route([
    ...TOOL_ROUTES.map(stubOf),
    ...UNLISTED_AS_LORE_API_DECLARES_THEM,
  ]);
  server.ext(
    "onPreHandler",
    planRouteGuard(server, async (planId) => PLAN_REPOS[planId] ?? null),
  );

  return async (key: string, where: Where, bearer: string) => {
    const [method, routePath] = key.split(" ");
    const res = await server.inject({
      method,
      url: urlOf(routePath, where),
      headers: { authorization: `Bearer ${bearer}` },
      payload: method === "GET" ? undefined : {},
    });

    return res.statusCode;
  };
}

function stubOf(key: string): ServerRoute {
  const [method, routePath] = key.split(" ");

  return {
    method: method as "GET" | "POST",
    path: routePath,
    options: optionsFor(routePath),
    handler: () => ({ ok: 1 }),
  };
}

function optionsFor(routePath: string): RouteOptions {
  if (routePath.startsWith("/api/plans")) {
    return {};
  }

  if (routePath.startsWith("/api/assembly-runs/")) {
    return { ...bearerScope("read"), ...repoLevel("read", RUN_RECORD) };
  }

  return routePath.includes("{owner}/{repo}")
    ? { ...bearerScope("read"), ...repoLevel("read") }
    : {
        ...bearerScope("read"),
        ...repoLevel("read", { from: "query", name: "repo" }),
      };
}

interface Where {
  repo: string;
  run: string;
  plan: string;
}

const OWN: Where = {
  repo: "acme/app",
  run: "run-acme-earlier",
  plan: "plan-acme",
};
const OTHER: Where = {
  repo: "other/secret",
  run: "run-secret",
  plan: "plan-secret",
};
const UNKNOWN: Where = { repo: "acme/app", run: "run-none", plan: "plan-none" };
const NAMING_NONE: Where = { repo: "", run: "run-acme", plan: "plan-acme" };

function urlOf(routePath: string, where: Where): string {
  const record = routePath.startsWith("/api/plans") ? where.plan : where.run;
  const url = routePath
    .replace("{owner}/{repo}", where.repo)
    .replace(/\{(id|planId)\}/, record)
    .replace(/\{[^}]+\}/g, "x");

  if (routePath.includes("{") || where.repo === "") {
    return url;
  }

  return `${url}?repo=${where.repo}`;
}

async function statuses(
  call: ReturnType<typeof lore>,
  keys: readonly string[],
  where: Where,
  bearer: string,
): Promise<Record<string, number>> {
  const entries: Array<[string, number]> = [];

  for (const key of keys) {
    entries.push([key, await call(key, where, bearer)]);
  }

  return Object.fromEntries(entries);
}

const every = (keys: readonly string[], status: number) =>
  Object.fromEntries(keys.map((key) => [key, status]));

const keyOf = (route: ServerRoute) => `${String(route.method)} ${route.path}`;

describe("the routes a gateway token reaches for the tools an agent is offered (FR-053, FR-054)", () => {
  beforeEach(() => {
    delete process.env.LORE_INGEST_TOKEN;
  });

  it("lets a visit token reach every tool route that names its run's repository, a run of it or a plan of it", async () => {
    expect({
      routes: TOOL_ROUTES.length,
      reached: await statuses(lore(), TOOL_ROUTES, OWN, "acme-read-write"),
    }).toEqual({ routes: 20, reached: every(TOOL_ROUTES, 200) });
  });

  it("compares the repository a tool route names with the visit's without regard to case", async () => {
    expect(await statuses(lore(), TOOL_ROUTES, OWN, "acme-upper")).toEqual(
      every(TOOL_ROUTES, 200),
    );
  });

  it("refuses a visit token with 403 on every tool route that names another repository, a run of another or a plan of another", async () => {
    expect(
      await statuses(lore(), TOOL_ROUTES, OTHER, "acme-read-write"),
    ).toEqual(every(TOOL_ROUTES, 403));
  });

  it("refuses a visit token with 403 on a run route or plan route that names a run or a plan Lore does not know", async () => {
    const records = TOOL_ROUTES.filter((key) => /\{(id|planId)\}/.test(key));

    expect({
      routes: records.length,
      refused: await statuses(lore(), records, UNKNOWN, "acme-read-write"),
    }).toEqual({ routes: 12, refused: every(records, 403) });
  });

  it("refuses a visit token with 403 on every run route of a server that holds no run lookup", async () => {
    const runs = TOOL_ROUTES.filter((key) => key.includes("/assembly-runs/"));

    expect(
      await statuses(lore({ runLookup: false }), runs, OWN, "acme-read-write"),
    ).toEqual(every(runs, 403));
  });

  it("answers a visit token that lists runs and names no repository the runs of its own run's repository, keeping its other filters", async () => {
    expect(await listRuns("/api/floor-runs?status=failed")).toEqual({
      status: 200,
      asked: [{ status: "failed", repo: "acme/app" }],
    });
  });

  it("refuses a visit token the list of runs of another repository with 403, asking the floor nothing", async () => {
    expect(await listRuns("/api/floor-runs?repo=other/secret")).toEqual({
      status: 403,
      asked: [],
    });
  });

  it("still refuses a visit token with 403 on every other route that finds its repository in the query when the request names none", async () => {
    const byQuery = TOOL_ROUTES.filter(
      (key) => !key.includes("{") && key !== "GET /api/floor-runs",
    );
    const call = lore();
    const refused: Record<string, number> = {};

    for (const key of byQuery) {
      refused[key] = await call(key, NAMING_NONE, "acme-read-write");
    }

    expect(refused).toEqual({ "GET /api/pr-status": 403 });
  });

  it("refuses a visit token that carries only context:read the edit of a plan of its own repository, and lets it read that plan", async () => {
    const call = lore();

    expect({
      edit: await call(
        "POST /api/plans/{planId}/agent-edits",
        OWN,
        "acme-read",
      ),
      read: await call("GET /api/plans/{id}/agent-view", OWN, "acme-read"),
      editWithWrite: await call(
        "POST /api/plans/{planId}/agent-edits",
        OWN,
        "acme-read-write",
      ),
    }).toEqual({ edit: 403, read: 200, editWithWrite: 200 });
  });

  it("still refuses a visit token with 403 on routes outside the list, for its own repository too: retry station, cancel, versions, the repository list, settings, a write on a listed read path and other plan routes", async () => {
    const keys = UNLISTED_AS_LORE_API_DECLARES_THEM.map(keyOf);

    expect(await statuses(lore(), keys, OWN, "acme-read-write")).toEqual(
      every(keys, 403),
    );
  });
});

async function listRuns(url: string) {
  const asked: unknown[] = [];
  const server = Hapi.server();

  registerBearerScope(server, () => null);
  registerRepoGuard(server, { canOpen: async () => true });
  server.route(
    floorRunsRoute(
      async (query) => {
        asked.push(query);

        return { runs: [], next_cursor: null };
      },
      async () => true,
    ),
  );
  const res = await server.inject({
    url,
    headers: { authorization: "Bearer acme-read-write" },
  });

  return { status: res.statusCode, asked };
}
