import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Hapi from "@hapi/hapi";
import type { Pool } from "pg";
import type { RepoPackSync } from "@re-cinq/lore-shared/models/repo-pack-sync.js";
import { InMemoryRepoPackSyncs } from "@re-cinq/lore-shared/project/repo-pack-syncs/repo-pack-syncs-memory.js";
import { FloorRuns } from "@re-cinq/lore-shared/project/runs/runs.js";
import { InMemoryFloorRuns } from "@re-cinq/lore-shared/project/runs/runs-memory.js";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { repoLinesRoutes } from "./repo-lines.js";

const originalEnv = { ...process.env };
const POOL = {} as Pool;

async function call(
  method: "GET" | "POST",
  url: string,
  syncedLines?: string[],
  pool: Pool | null = POOL,
) {
  const syncs = new InMemoryRepoPackSyncs();
  const floor = new InMemoryFloorRuns();

  if (syncedLines) {
    await syncs.write(syncWith(syncedLines));
  }
  const server = Hapi.server();

  registerBearerScope(server, () => makePool() as never);
  server.route(
    repoLinesRoutes(
      () => pool,
      () => ({
        syncs,
        runsOf: async (repo) => new FloorRuns(repo, floor),
        ownVersions: () => null,
        floorLines: () => null,
        defaultBranch: async () => "main",
      }),
    ),
  );
  const res = await server.inject({ method, url, headers: AUTH });

  return {
    status: res.statusCode,
    body: JSON.parse(res.payload),
    runs: (await floor.runs.list({ open: true }, {})).items,
  };
}

function syncWith(lines: string[]): RepoPackSync {
  return {
    repo: "acme/widgets",
    commit: "9a7b72d",
    belowVersion: null,
    appliedAt: null,
    agents: [],
    skills: [],
    lines,
    refusedFiles: [],
    error: null,
    errorAt: null,
  };
}

describe("repository lines routes", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.FLOOR_API_URL = "http://floor.test";
    process.env.FLOOR_SERVICE_TOKEN = "floor-token";
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("lists triage-experiment of acme/widgets with its floor id", async () => {
    const { status, body } = await call(
      "GET",
      "/api/repos/acme/widgets/lines",
      ["triage-experiment"],
    );

    expect({ status, body }).toEqual({
      status: 200,
      body: {
        lines: [
          {
            name: "triage-experiment",
            floor_id: "acme-widgets-triage-experiment",
          },
        ],
      },
    });
  });

  it("lists no line for a repository that never synced", async () => {
    const { status, body } = await call("GET", "/api/repos/acme/widgets/lines");

    expect({ status, body }).toEqual({ status: 200, body: { lines: [] } });
  });

  it("starts triage-experiment of acme/widgets and answers the run id", async () => {
    const { status, body, runs } = await call(
      "POST",
      "/api/repos/acme/widgets/lines/triage-experiment/start",
      ["triage-experiment"],
    );

    expect({
      status,
      body,
      started: runs.map((run) => [run.id, run.lineId, run.repo]),
    }).toEqual({
      status: 201,
      body: { run_id: "run-1" },
      started: [
        ["run-1", "acme-widgets-triage-experiment", "github.com/acme/widgets"],
      ],
    });
  });

  it("answers 404 naming second-experiment and starts nothing when the sync does not list it", async () => {
    const { status, body, runs } = await call(
      "POST",
      "/api/repos/acme/widgets/lines/second-experiment/start",
      ["triage-experiment"],
    );

    expect({ status, body, runs }).toEqual({
      status: 404,
      body: { error: "acme/widgets has no line second-experiment" },
      runs: [],
    });
  });

  it("answers 503 when there is no database", async () => {
    const { status } = await call(
      "GET",
      "/api/repos/acme/widgets/lines",
      undefined,
      null,
    );

    expect(status).toBe(503);
  });

  it("answers 503 no_floor and starts nothing when the install has no floor", async () => {
    delete process.env.FLOOR_API_URL;

    const { status, body, runs } = await call(
      "POST",
      "/api/repos/acme/widgets/lines/triage-experiment/start",
      ["triage-experiment"],
    );

    expect({ status, body, runs }).toEqual({
      status: 503,
      body: { error: "no_floor" },
      runs: [],
    });
  });
});
