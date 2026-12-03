import Hapi from "@hapi/hapi";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  planRun,
  recordedPlanFloor,
} from "@re-cinq/lore-shared/floor/recorded-plan-floor.js";
import { valueItem } from "@re-cinq/lore-shared/floor/floor-items.js";
import {
  withRunStarts,
  type RunStartRow,
  type RunStartStore,
} from "@re-cinq/lore-shared/floor/run-starts.js";
import { specBranchOf } from "@re-cinq/lore-shared/feature-planning/spec-branch.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { registerRepoGuard } from "../../http/repo-guard.js";
import type { RepoAccess } from "../../../work/auth/repo-access.js";
import {
  approveFloorPlan,
  type FloorPlanDeps,
} from "@re-cinq/lore-shared/project/plans/floor-plan-line.js";
import { planFloorOf } from "@re-cinq/lore-shared/project/plans/plan-floor.js";
import {
  planLifecycleRoutes,
  type PlanLifecyclePorts,
} from "./plan-lifecycle.js";
import { type PlanVerbSeams } from "./plan-verbs-for.js";
import { plansRoutes } from "./plans.js";

const REPO = "re-cinq/lore";
const GITHUB_REPO_ID = 2002;
const ACTOR_GITHUB_ID = 4242;
const PLAN_ID = "0f3c2a2e-6b1a-4c5e-9d2f-1a2b3c4d5e6f";
const SESSION_HEADERS = { authorization: "Bearer user-session-token" };
const FIXED_NOW = new Date("2026-11-26T10:00:00.000Z");

const PLAN_ROW = {
  id: PLAN_ID,
  repo: REPO,
  title: "Faster checkout",
  type: "feature",
  template_version: 1,
  status: "draft",
  approval: null,
  current_version: 1,
  created_by: "ada",
  created_at: new Date("2026-09-24T10:00:00Z"),
  updated_at: new Date("2026-09-24T10:00:00Z"),
};

const REFINE_BODY = {
  actor: "ada",
  slot: "intent",
  title: "Intent",
  baseHash: "3f9a",
  inputs: {},
  uses: {},
};

describe("Planning runs record their starter and repository (FR-080, FR-215)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: FIXED_NOW, toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-080" })(
    "records start_kind person and the signed-in caller's GitHub numeric id when a planning run starts from a session request",
    async () => {
      const drafting = await runSignedInStart("draft", "drafting", {
        known: "Slow checkout.",
        createdBy: "ada",
      });
      const refine = await runSignedInStart("draft", "refine", REFINE_BODY);
      const prototype = await runSignedInStart("draft", "prototype", {
        actor: "ada",
      });
      const specWork = await runSignedInStart("approved", "spec-work", {
        createdBy: "ada",
      });
      const expectedRow: RunStartRow = {
        runId: "run-new",
        startKind: "person",
        actorGithubId: ACTOR_GITHUB_ID,
        githubRepoId: GITHUB_REPO_ID,
      };

      expect({
        statuses: [
          drafting.statusCode,
          refine.statusCode,
          prototype.statusCode,
          specWork.statusCode,
        ],
        drafting: drafting.rows,
        refine: refine.rows,
        prototype: prototype.rows,
        specWork: specWork.rows,
      }).toEqual({
        statuses: [202, 202, 202, 202],
        drafting: [expectedRow],
        refine: [expectedRow],
        prototype: [expectedRow],
        specWork: [expectedRow],
      });
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-215" })(
    "keeps the starter the first run recorded when resuming after approval with no person behind the start",
    async () => {
      const firstRun = planRun({
        id: "run-first",
        outcome: "success",
        finishedAt: "2026-10-01T10:00:00.000Z",
        startItems: {
          repo: {
            kind: "git",
            ref: "github.com/re-cinq/lore@lore/feature-planning/p1",
            by: "lore",
          },
          plan_id: { kind: "value", ref: "p1", by: "lore" },
          started_by: valueItem(`person:${ACTOR_GITHUB_ID}`),
        },
      });
      const recorded = recordedPlanFloor({ runs: [firstRun] });
      const { store, rows } = memoryRunStartStore([
        {
          runId: "run-first",
          startKind: "person",
          actorGithubId: ACTOR_GITHUB_ID,
          githubRepoId: GITHUB_REPO_ID,
        },
      ]);
      const deps: FloorPlanDeps = {
        floor: planFloorOf(withRunStarts(recorded.floor, store)),
        specBranch: async (plan) => specBranchOf(plan),
        baseBranch: () => Promise.resolve("main"),
        specPrState: () => Promise.resolve(null),
        pulls: {
          listReviewThreads: async () => [],
          listComments: async () => [],
          listReviews: async () => [],
        },
        savedStory: async () => undefined,
        recordRefineAsk: async () => {},
      };

      await approveFloorPlan(deps, {
        plan: {
          id: "p1",
          repo: REPO,
          title: "Faster checkout",
          status: "approved",
        },
        planMarkdown: "# Plan",
        brief: "Approved.",
      });

      expect(rows).toEqual([
        {
          runId: "run-first",
          startKind: "person",
          actorGithubId: ACTOR_GITHUB_ID,
          githubRepoId: GITHUB_REPO_ID,
        },
        {
          runId: "run-new",
          startKind: "person",
          actorGithubId: ACTOR_GITHUB_ID,
          githubRepoId: GITHUB_REPO_ID,
        },
      ]);
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-215" })(
    "records a schedule start when resuming after approval with no person behind the start and a first run that recorded no starter",
    async () => {
      const firstRun = planRun({
        id: "run-first",
        outcome: "success",
        finishedAt: "2026-10-01T10:00:00.000Z",
        startItems: {
          repo: {
            kind: "git",
            ref: "github.com/re-cinq/lore@lore/feature-planning/p1",
            by: "lore",
          },
          plan_id: { kind: "value", ref: "p1", by: "lore" },
        },
      });
      const recorded = recordedPlanFloor({ runs: [firstRun] });
      const { store, rows } = memoryRunStartStore();
      const deps: FloorPlanDeps = {
        floor: planFloorOf(withRunStarts(recorded.floor, store)),
        specBranch: async (plan) => specBranchOf(plan),
        baseBranch: () => Promise.resolve("main"),
        specPrState: () => Promise.resolve(null),
        pulls: {
          listReviewThreads: async () => [],
          listComments: async () => [],
          listReviews: async () => [],
        },
        savedStory: async () => undefined,
        recordRefineAsk: async () => {},
      };

      await approveFloorPlan(deps, {
        plan: {
          id: "p1",
          repo: REPO,
          title: "Faster checkout",
          status: "approved",
        },
        planMarkdown: "# Plan",
        brief: "Approved.",
      });

      expect(rows).toEqual([
        {
          runId: "run-new",
          startKind: "schedule",
          actorGithubId: null,
          githubRepoId: GITHUB_REPO_ID,
        },
      ]);
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-215" })(
    "refuses a planning start with no credential or a made-up one with 401, starts no run and records no starter",
    async () => {
      const scene = serverScene("draft", noTokenPool());
      const replies: number[] = [];

      for (const request of UNSIGNED_PLAN_STARTS) {
        const reply = await scene.server.inject({
          method: "POST",
          url: `/api/repos/${REPO}/plans/${PLAN_ID}/${request.verb}`,
          headers: request.headers,
          payload: request.payload,
        });

        replies.push(reply.statusCode);
      }

      expect({
        statuses: replies,
        floorStarts: scene.floorRequests.filter((request) =>
          request.path.endsWith("/start"),
        ),
        runStarts: scene.rows,
      }).toEqual({
        statuses: [401, 401, 401, 401, 401, 401],
        floorStarts: [],
        runStarts: [],
      });
    },
  );

  it.extend({ spec: "specs/machine-callers-own-credentials/spec.md#FR-080" })(
    "refuses a planning start with 403 to a signed-in person who cannot write the plan's repository, starts no run and records no starter",
    async () => {
      const replies: number[] = [];
      const floorStarts: unknown[] = [];
      const runStarts: RunStartRow[] = [];

      for (const attempt of WRITE_REFUSED_PLAN_STARTS) {
        const scene = serverScene(
          "draft",
          sessionPool("draft"),
          attempt.access,
        );
        const reply = await scene.server.inject({
          method: "POST",
          url: `/api/repos/${REPO}/plans/${PLAN_ID}/${attempt.verb}`,
          headers: SESSION_HEADERS,
          payload: attempt.payload,
        });

        replies.push(reply.statusCode);
        floorStarts.push(
          ...scene.floorRequests.filter((r) => r.path.endsWith("/start")),
        );
        runStarts.push(...scene.rows);
      }

      expect({ statuses: replies, floorStarts, runStarts }).toEqual({
        statuses: [403, 403, 403, 403, 403, 403],
        floorStarts: [],
        runStarts: [],
      });
    },
  );
});

async function runSignedInStart(
  status: "draft" | "approved",
  verb: string,
  payload: Record<string, unknown>,
) {
  const scene = serverScene(status);
  const reply = await scene.server.inject({
    method: "POST",
    url: `/api/repos/${REPO}/plans/${PLAN_ID}/${verb}`,
    headers: SESSION_HEADERS,
    payload,
  });

  return { statusCode: reply.statusCode, rows: scene.rows };
}

function serverScene(
  status: "draft" | "approved" = "draft",
  pool: Pool = sessionPool(status),
  access?: RepoAccess,
) {
  const recorded = recordedPlanFloor({ runs: [] });
  const { store, rows } = memoryRunStartStore();
  const floor = withRunStarts(recorded.floor, store);
  const seams: PlanVerbSeams = {
    livePlan: async () => ({
      meta: { ...PLAN_ROW, status } as never,
      blocks: [],
    }),
    floorDeps: {
      floor: planFloorOf(floor),
      specBranch: async (plan) => specBranchOf(plan),
      baseBranch: () => Promise.resolve("main"),
      specPrState: () => Promise.resolve(null),
      recordRefineAsk: () => Promise.resolve(),
      savedStory: async () => undefined,
      pulls: {
        listReviewThreads: async () => [],
        listComments: async () => [],
        listReviews: async () => [],
      },
    },
  };
  const server = Hapi.server();

  registerBearerScope(server, () => pool);

  if (access) {
    registerRepoGuard(server, access);
  }
  server.route([
    ...plansRoutes(() => pool, seams),
    ...planLifecycleRoutes({
      service: {
        reopenPlan: async () => PLAN_ROW,
      } as unknown as PlanLifecyclePorts["service"],
      getPool: () => pool,
      ...seams,
    }),
  ]);

  return { server, rows, floorRequests: recorded.requests };
}

function memoryRunStartStore(initial: RunStartRow[] = []) {
  const rows = [...initial];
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

function sessionPool(status: "draft" | "approved"): Pool {
  return {
    query: async (sql: string) => {
      if (sql.includes("pipeline.api_tokens")) {
        return {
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
        };
      }

      if (sql.includes("assembly_runs")) {
        return { rows: [] };
      }

      return { rows: [{ ...PLAN_ROW, status }] };
    },
  } as unknown as Pool;
}

function noTokenPool(): Pool {
  return {
    query: async (sql: string) =>
      sql.includes("pipeline.api_tokens")
        ? { rows: [] }
        : { rows: [{ ...PLAN_ROW, status: "draft" }] },
  } as unknown as Pool;
}

const READ_ONLY_PERSON: RepoAccess = {
  canOpen: async (principal, _repo, level = "read") =>
    principal.user === null || level === "read",
};

const OUTSIDER: RepoAccess = {
  canOpen: async (principal) => principal.user === null,
};

const PLAN_START_BODIES = [
  { verb: "drafting", payload: { known: "Slow checkout.", createdBy: "ada" } },
  { verb: "refine", payload: REFINE_BODY },
  { verb: "prototype", payload: { actor: "ada" } },
] as const;

const UNSIGNED_PLAN_STARTS = [
  {},
  { authorization: "Bearer made-up-token" },
].flatMap((headers) => PLAN_START_BODIES.map((body) => ({ ...body, headers })));

const WRITE_REFUSED_PLAN_STARTS = [READ_ONLY_PERSON, OUTSIDER].flatMap(
  (access) => PLAN_START_BODIES.map((body) => ({ ...body, access })),
);
