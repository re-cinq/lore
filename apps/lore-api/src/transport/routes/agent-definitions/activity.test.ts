import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Hapi from "@hapi/hapi";
import { Project } from "@re-cinq/lore-shared";
import { AgentActivity } from "@re-cinq/lore-shared/project/agents/agent-activity.js";
import { InMemoryFloorRuns } from "@re-cinq/lore-shared/project/runs/runs-memory.js";
import {
  NO_FLOOR_RUNS_DETAIL,
  noFloorRuns,
} from "@re-cinq/lore-shared/project/runs/runs-no-floor.js";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { registerBearerScope } from "../../http/bearer-scope.js";
import {
  agentDefinitionActivityRoute,
  type ActivitySources,
} from "./activity.js";

const originalEnv = { ...process.env };

function costsRow(key: string, visits: number, costUsd: number) {
  return {
    key,
    visits,
    costUsd,
    tokensIn: visits * 100,
    tokensOut: visits * 10,
    visitsMissingCost: 0,
    unpriced: [],
  };
}

function reviewedOnBoth(): InMemoryFloorRuns {
  const floor = new InMemoryFloorRuns();

  floor.spent("github.com/re-cinq/lore", costsRow("review-story", 2, 0.5));
  floor.spent("github.com/re-cinq/other", costsRow("review-story", 7, 3));

  return floor;
}

function sourcesOver(floor: InMemoryFloorRuns | null) {
  const projectOf = vi.fn(
    async (_pool: unknown, repo: string) =>
      new Project(repo, new Map([["runs", floor ?? noFloorRuns]])),
  );
  const org = vi.fn(
    () =>
      floor &&
      new AgentActivity((filter) => floor.costs.summary(filter, "station")),
  );

  return { org, projectOf } satisfies ActivitySources;
}

async function activityAt(
  url: string,
  sources: ActivitySources,
  pool: unknown = makePool(),
) {
  const server = Hapi.server();

  registerBearerScope(server, () => makePool() as never);
  server.route(agentDefinitionActivityRoute(() => pool as never, sources));
  const res = await server.inject({ method: "GET", url, headers: AUTH });

  return { status: res.statusCode, body: JSON.parse(res.payload) };
}

describe("GET /api/agent-definitions/activity", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("answers review-story with re-cinq/lore's 2 visits and $0.50 alone, given ?repo=re-cinq/lore", async () => {
    const res = await activityAt(
      "/api/agent-definitions/activity?repo=re-cinq/lore",
      sourcesOver(reviewedOnBoth()),
    );

    expect(res).toMatchObject({
      status: 200,
      body: {
        activity: [
          {
            name: "review-story",
            visits: 2,
            cost_usd: 0.5,
            tokens_in: 200,
            tokens_out: 20,
          },
        ],
      },
    });
  });

  it("answers no activity for re-cinq/new, whose runs spent nothing", async () => {
    const res = await activityAt(
      "/api/agent-definitions/activity?repo=re-cinq/new",
      sourcesOver(reviewedOnBoth()),
    );

    expect(res.body.activity).toEqual([]);
  });

  it("answers the floor's org-wide review-story row when no repo is named", async () => {
    const res = await activityAt("/api/agent-definitions/activity", {
      ...sourcesOver(null),
      org: () =>
        new AgentActivity(async () => [costsRow("review-story", 9, 3.5)]),
    });

    expect(res.body.activity).toEqual([
      {
        name: "review-story",
        visits: 9,
        cost_usd: 3.5,
        tokens_in: 900,
        tokens_out: 90,
      },
    ]);
  });

  it("refuses ?repo=re-cinq/lore with 503 on a deployment given no floor, through its Project, asking the org floor nothing", async () => {
    const sources = sourcesOver(null);
    const res = await activityAt(
      "/api/agent-definitions/activity?repo=re-cinq/lore",
      sources,
    );

    expect(res).toEqual({ status: 503, body: { error: NO_FLOOR_RUNS_DETAIL } });
    expect(sources.org).not.toHaveBeenCalled();
  });

  it("refuses the org-wide activity with 503 on a deployment given no floor, building no Project", async () => {
    const sources = sourcesOver(null);
    const res = await activityAt("/api/agent-definitions/activity", sources);

    expect(res).toEqual({ status: 503, body: { error: "floor unavailable" } });
    expect(sources.projectOf).not.toHaveBeenCalled();
  });

  it("refuses ?repo=re-cinq/lore with 503 when no database is configured, building no Project", async () => {
    const sources = sourcesOver(reviewedOnBoth());
    const res = await activityAt(
      "/api/agent-definitions/activity?repo=re-cinq/lore",
      sources,
      null,
    );

    expect(res.status).toEqual(503);
    expect(sources.projectOf).not.toHaveBeenCalled();
  });

  it("refuses an empty ?repo= with 400, building no Project", async () => {
    const sources = sourcesOver(reviewedOnBoth());
    const res = await activityAt(
      "/api/agent-definitions/activity?repo=",
      sources,
    );

    expect(res.status).toEqual(400);
    expect(sources.projectOf).not.toHaveBeenCalled();
  });

  it("refuses ?repo=re-cinq, which names no repository, with 400, building no Project", async () => {
    const sources = sourcesOver(reviewedOnBoth());
    const res = await activityAt(
      "/api/agent-definitions/activity?repo=re-cinq",
      sources,
    );

    expect(res.status).toEqual(400);
    expect(sources.projectOf).not.toHaveBeenCalled();
  });
});
