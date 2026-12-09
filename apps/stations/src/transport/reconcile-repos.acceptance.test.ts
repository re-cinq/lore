import {
  CRON_EMITTERS,
  cronTickEventNames,
} from "@re-cinq/lore-shared/scheduler/cron-emitters.js";
import { initPool, resetPool } from "@re-cinq/lore-shared/db/pg-pool.js";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildStationHandlers } from "../events/handlers.js";
import { resetServiceStations } from "../events/runner/service-stations.js";
import { buildServer } from "./server.js";

vi.mock("../outbound/project-boot.js", async (original) => {
  const { LORE_INGEST_WORKFLOW_CONTENT, LORE_INGEST_WORKFLOW_PATH } =
    await import("@re-cinq/lore-shared");

  return {
    ...(await original<typeof import("../outbound/project-boot.js")>()),
    projectFor: async () => ({
      repo: {
        defaultBranch: async () => "main",
        headSha: async () => "sha-main",
        readStrict: async (path: string) =>
          path === LORE_INGEST_WORKFLOW_PATH
            ? LORE_INGEST_WORKFLOW_CONTENT
            : null,
      },
      pulls: { listByHead: async () => [] },
    }),
  };
});
vi.mock("../work/reconcile-repos/workflow-lock.js", () => ({
  withWorkflowLock: async (
    _pool: unknown,
    _repo: string,
    step: (session: unknown) => Promise<unknown>,
  ) => ({
    held: true,
    value: await step({ holdOnboarding: async () => true }),
  }),
}));

const STATION_TOKEN = "stations-reconcile-token";
const FIXED_TIMESTAMP = "2026-11-26T04:00:00.000Z";

interface ReconcileCall {
  path: string;
  authorization: string | undefined;
}

describe("reconcile-repos station sweep", () => {
  const servers: Server[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetPool();
    resetServiceStations();
    await Promise.all(servers.splice(0).map(closeServer));
  });

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-241",
  })(
    "schedules cron.reconcile_repos.tick hourly, visits every onboarded repository via POST /api/stations/reconcile-repos, continues past failures, and tallies the summary",
    async () => {
      const api = await startMockLoreApi(servers, (repo) =>
        answerForSweepRepo(repo),
      );

      stubStationsEnv(api.baseUrl);
      stubOnboardedRepos(["o/a", "o/b", "o/c", "o/d"]);

      const emitter = CRON_EMITTERS.find(
        (entry) => entry.name === "reconcile_repos",
      );
      const handlers = buildStationHandlers();
      const response = await buildServer().inject({
        method: "POST",
        url: "/api/stations/reconcile-repos",
        headers: { authorization: `Bearer ${STATION_TOKEN}` },
      });
      const body = (response.result ?? {}) as { summary?: string };

      expect({
        emitter: emitter
          ? { name: emitter.name, schedule: emitter.schedule }
          : undefined,
        hasReason: Boolean(emitter?.reason),
        tickNamed: cronTickEventNames().includes("cron.reconcile_repos.tick"),
        handlerRegistered: handlers.has("cron.reconcile_repos.tick"),
        stationStatus: response.statusCode,
        summary: body.summary,
        calledPaths: api.calls.map((call) => call.path),
        authorizations: api.calls.map((call) => call.authorization),
      }).toEqual({
        emitter: {
          name: "reconcile_repos",
          schedule: "17 * * * *",
        },
        hasReason: true,
        tickNamed: true,
        handlerRegistered: true,
        stationStatus: 200,
        summary:
          "repository moves: 1 moved (o/d), 1 pending (o/c), 2 failed (o/a, o/b)",
        calledPaths: [
          "/api/repos/o/a/reconcile",
          "/api/repos/o/b/reconcile",
          "/api/repos/o/c/reconcile",
          "/api/repos/o/d/reconcile",
        ],
        authorizations: [
          `Bearer ${STATION_TOKEN}`,
          `Bearer ${STATION_TOKEN}`,
          `Bearer ${STATION_TOKEN}`,
          `Bearer ${STATION_TOKEN}`,
        ],
      });
    },
  );

  it.extend({
    spec: "specs/machine-callers-own-credentials/spec.md#FR-242",
  })(
    "stops the sweep without calling remaining repositories when lore-api answers 503 because LORE_REPOSITORY_MOVES is not true",
    async () => {
      const api = await startMockLoreApi(servers, () => ({
        status: 503,
        body: { error: "repository_moves_off" },
      }));

      stubStationsEnv(api.baseUrl);
      stubOnboardedRepos(["o/a", "o/b"]);

      const response = await buildServer().inject({
        method: "POST",
        url: "/api/stations/reconcile-repos",
        headers: { authorization: `Bearer ${STATION_TOKEN}` },
      });

      expect({
        stationStatus: response.statusCode,
        calledPaths: api.calls.map((call) => call.path),
      }).toEqual({
        stationStatus: 200,
        calledPaths: ["/api/repos/o/a/reconcile"],
      });
    },
  );
});

function answerForSweepRepo(repo: string): { status: number; body: unknown } {
  const answers: Record<string, { status: number; body: unknown }> = {
    "o/a": { status: 403, body: { error: "forbidden" } },
    "o/b": {
      status: 200,
      body: { webhook: "failed", ci_auth: "set", errors: ["hook failed"] },
    },
    "o/c": {
      status: 200,
      body: { webhook: "pending", ci_auth: "set", errors: [] },
    },
    "o/d": {
      status: 200,
      body: { webhook: "moved", ci_auth: "kept", errors: [] },
    },
  };

  return answers[repo] ?? { status: 404, body: { error: "not_found" } };
}

function stubStationsEnv(loreApiUrl: string): void {
  vi.stubEnv("LORE_STATION_TOKEN", STATION_TOKEN);
  vi.stubEnv("LORE_API_URL", loreApiUrl);
  vi.stubEnv("LORE_DB_HOST", "127.0.0.1");
  vi.stubEnv("LORE_DB_PORT", "5432");
  vi.stubEnv("LORE_DB_NAME", "lore");
  vi.stubEnv("LORE_DB_USER", "lore");
  vi.stubEnv("LORE_DB_PASSWORD", "lore");
  initPool();
}

function stubOnboardedRepos(repos: string[]): void {
  const rows = repos.map((fullName) => ({
    full_name: fullName,
    last_ingested_at: FIXED_TIMESTAMP,
    workflow_moved: true,
  }));

  vi.spyOn(pg.Pool.prototype, "query").mockImplementation((async (
    sql: unknown,
    params?: unknown[],
  ) => {
    const text = String(sql);

    if (text.includes("FROM lore.repos")) {
      const matched = params?.[0]
        ? rows.filter((row) => row.full_name === params[0])
        : rows;

      return { rows: matched, rowCount: matched.length };
    }

    return { rows: [], rowCount: 0 };
  }) as never);
}

async function startMockLoreApi(
  servers: Server[],
  answerFor: (repo: string) => { status: number; body: unknown },
): Promise<{ baseUrl: string; calls: ReconcileCall[] }> {
  const calls: ReconcileCall[] = [];
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const match = /^\/api\/repos\/([^/]+\/[^/]+)\/reconcile$/.exec(pathname);

    if (req.method !== "POST" || !match) {
      res.writeHead(404).end();

      return;
    }

    calls.push({
      path: pathname,
      authorization: req.headers.authorization,
    });
    const reply = answerFor(match[1]);

    res
      .writeHead(reply.status, { "content-type": "application/json" })
      .end(JSON.stringify(reply.body));
  });

  servers.push(server);

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const { port } = server.address() as AddressInfo;

  return { baseUrl: `http://127.0.0.1:${port}`, calls };
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}
