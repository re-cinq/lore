import Hapi from "@hapi/hapi";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitItem, valueItem } from "@re-cinq/lore-shared/floor/floor-items.js";
import { recordedFloor } from "@re-cinq/lore-shared/floor/recorded-floor.js";
import {
  withRunStarts,
  type RunStartRow,
  type RunStartStore,
} from "@re-cinq/lore-shared/floor/run-starts.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { UpgradeRunFloor } from "../../../work/floor/upgrade-run.js";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { registerRepoGuard } from "../../http/repo-guard.js";
import { registerRunRepoGuard } from "../../http/run-repo-guard.js";
import type { RepoAccess } from "../../../work/auth/repo-access.js";
import { upgradeRoutes } from "./upgrade-run.js";

const REPO = "acme/app";
const GITHUB_REPO_ID = 2002;
const ACTOR_GITHUB_ID = 4242;
const FIXED_NOW = new Date("2026-11-26T10:00:00.000Z");

describe("Upgraded runs record their starter and repository (FR-080, FR-215)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: FIXED_NOW, toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-080" })(
    "records start_kind person and the signed-in caller's GitHub numeric id when a run is upgraded from a session request",
    async () => {
      const recorded = recordedFloor((request) => {
        if (request.path === "/assembly-runs/old-run") {
          return {
            run: {
              id: "old-run",
              lineId: "code-review",
              lineHash: "h1",
              repo: `github.com/${REPO}`,
              subjectKey: "pr_url:https://github.com/acme/app/pull/7",
              startItems: {
                repo: gitItem(REPO, "feat/x"),
                pr_url: valueItem("https://github.com/acme/app/pull/7"),
                started_by: valueItem("schedule"),
              },
              outcome: "failed",
              reason: null,
              createdAt: "2026-11-25T10:00:00.000Z",
              finishedAt: "2026-11-25T10:05:00.000Z",
            },
            bag: {},
          };
        }

        if (request.path === "/assembly-lines/code-review") {
          return { id: "code-review", hash: "h2" };
        }

        if (request.path === "/assembly-lines/code-review/start") {
          return {
            run: {
              id: "new-run",
              lineId: "code-review",
              lineHash: "h2",
              repo: `github.com/${REPO}`,
              subjectKey: "pr_url:https://github.com/acme/app/pull/7",
              startItems: {},
              outcome: null,
              reason: null,
              createdAt: "2026-11-26T10:00:00.000Z",
              finishedAt: null,
            },
            joined: false,
          };
        }

        return undefined;
      });
      const { store, rows } = memoryRunStartStore();
      const floor = withRunStarts(recorded.floor, store);
      const server = Hapi.server();

      registerBearerScope(server, () => sessionPool());
      server.route(upgradeRoutes(() => floor as unknown as UpgradeRunFloor));

      const response = await server.inject({
        method: "POST",
        url: "/api/assembly-runs/old-run/upgrade",
        headers: { authorization: "Bearer user-session-token" },
      });

      expect({
        statusCode: response.statusCode,
        body: response.result,
        runStarts: rows,
      }).toEqual({
        statusCode: 201,
        body: { run_id: "new-run" },
        runStarts: [
          {
            runId: "new-run",
            startKind: "person",
            actorGithubId: ACTOR_GITHUB_ID,
            githubRepoId: GITHUB_REPO_ID,
          },
        ],
      });
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-215" })(
    "refuses an upgrade with no credential or a made-up one with 401, starts no run and records no starter",
    async () => {
      const recorded = recordedFloor(() => undefined);
      const { store, rows } = memoryRunStartStore();
      const floor = withRunStarts(recorded.floor, store);
      const server = Hapi.server();

      registerBearerScope(server, () => noTokenPool());
      server.route(upgradeRoutes(() => floor as unknown as UpgradeRunFloor));

      const anonymous = await server.inject({
        method: "POST",
        url: "/api/assembly-runs/old-run/upgrade",
      });
      const madeUp = await server.inject({
        method: "POST",
        url: "/api/assembly-runs/old-run/upgrade",
        headers: { authorization: "Bearer made-up-token" },
      });

      expect({
        statuses: [anonymous.statusCode, madeUp.statusCode],
        floorRequests: recorded.requests,
        runStarts: rows,
      }).toEqual({ statuses: [401, 401], floorRequests: [], runStarts: [] });
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-080" })(
    "refuses an upgrade with 403 to a signed-in person who cannot write the run's repository, starts no run and records no starter",
    async () => {
      const statuses: number[] = [];
      const floorStarts: unknown[] = [];
      const runStarts: RunStartRow[] = [];

      for (const access of [READ_ONLY_PERSON, OUTSIDER]) {
        const recorded = recordedFloor(() => undefined);
        const { store, rows } = memoryRunStartStore();
        const floor = withRunStarts(recorded.floor, store);
        const server = Hapi.server();

        registerBearerScope(server, () => sessionPool());
        registerRepoGuard(server, access);
        registerRunRepoGuard(
          server,
          async () => REPO,
          async () => true,
        );
        server.route(upgradeRoutes(() => floor as unknown as UpgradeRunFloor));

        const response = await server.inject({
          method: "POST",
          url: "/api/assembly-runs/old-run/upgrade",
          headers: { authorization: "Bearer user-session-token" },
        });

        statuses.push(response.statusCode);
        floorStarts.push(
          ...recorded.requests.filter((r) => r.path.endsWith("/start")),
        );
        runStarts.push(...rows);
      }

      expect({ statuses, floorStarts, runStarts }).toEqual({
        statuses: [403, 403],
        floorStarts: [],
        runStarts: [],
      });
    },
  );
});

const READ_ONLY_PERSON: RepoAccess = {
  canOpen: async (principal, _repo, level = "read") =>
    principal.user === null || level === "read",
};

const OUTSIDER: RepoAccess = {
  canOpen: async (principal) => principal.user === null,
};

function noTokenPool(): Pool {
  return { query: async () => ({ rows: [] }) } as unknown as Pool;
}

function memoryRunStartStore() {
  const rows: RunStartRow[] = [];
  const store: RunStartStore = {
    githubRepoIdOf: async (repo) => {
      enforceTrue(repo === REPO, Error, `unexpected repo ${repo}`);

      return GITHUB_REPO_ID;
    },
    record: async (row) => {
      rows.push(row);
    },
  };

  return { store, rows };
}

function sessionPool(): Pool {
  return {
    query: async () => ({
      rows: [
        {
          id: "session-1",
          scopes: ["admin"],
          kind: "user",
          github_id: String(ACTOR_GITHUB_ID),
          login: "ada",
          displayName: "Ada",
          avatarUrl: null,
          repos: [REPO],
          github_repo_ids: [],
          reposRefreshedAt: FIXED_NOW,
          membership_checked_at: FIXED_NOW,
          startedAt: FIXED_NOW,
          expiresAt: null,
        },
      ],
    }),
  } as unknown as Pool;
}
