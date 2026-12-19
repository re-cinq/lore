import Hapi from "@hapi/hapi";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunView } from "@re-cinq/lore-shared/floor/floor-client.js";
import {
  planRun,
  planVisit,
  recordedPlanFloor,
} from "@re-cinq/lore-shared/floor/recorded-plan-floor.js";
import {
  withRunStarts,
  type RunStartRow,
  type RunStartStore,
} from "@re-cinq/lore-shared/floor/run-starts.js";
import { specBranchOf } from "@re-cinq/lore-shared/feature-planning/spec-branch.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { setAppClientWriteGuard } from "@re-cinq/lore-shared/project/lib/app-client-guard.js";
import { planFloorOf } from "@re-cinq/lore-shared/project/plans/plan-floor.js";
import { startSpecWork } from "../../../app/register-planning.js";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { registerPersonAppClientGuard } from "../../http/person-request-context.js";
import {
  planLifecycleRoutes,
  type PlanLifecyclePorts,
} from "./plan-lifecycle.js";
import type { PlanVerbSeams } from "./plan-verbs-for.js";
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

function scene(
  status: "draft" | "approved",
  given: {
    runs?: RunView[];
    visits?: Record<string, ReturnType<typeof planVisit>[]>;
  } = {},
) {
  const recorded = recordedPlanFloor({
    runs: given.runs ?? [],
    visits: given.visits ?? {},
  });
  const { store, rows } = memoryRunStartStore();
  const pool = sessionPool(status);
  const reopened: string[] = [];
  const seams: PlanVerbSeams = {
    livePlan: async () => ({
      meta: { ...PLAN_ROW, status } as never,
      blocks: [],
    }),
    floorDeps: {
      floor: planFloorOf(withRunStarts(recorded.floor, store)),
      specBranch: async (plan) => specBranchOf(plan),
      baseBranch: () => Promise.resolve("main"),
      specPrState: () => Promise.resolve(null),
      recordRefineAsk: async () => {},
      savedStory: async () => undefined,
      pulls: {
        listReviewThreads: async () => [],
        listComments: async () => [],
        listReviews: async () => [],
      },
    },
  };
  const service = {
    approvePlan: async () => {
      const approved = { ...PLAN_ROW, status: "approved", createdBy: "ada" };

      await startSpecWork(approved as never, seams);

      return approved;
    },
    reopenPlan: async (planId: string) => {
      reopened.push(planId);

      return { ...PLAN_ROW, status: "draft" };
    },
  } as unknown as PlanLifecyclePorts["service"];
  const server = Hapi.server();

  registerBearerScope(server, () => pool);
  registerPersonAppClientGuard(server);
  server.route([
    ...plansRoutes(() => pool, seams),
    ...planLifecycleRoutes({ service, getPool: () => pool, ...seams }),
  ]);

  const call = (verb: string, payload: object) =>
    server.inject({
      method: "POST",
      url: `/api/repos/${REPO}/plans/${PLAN_ID}/${verb}`,
      headers: SESSION_HEADERS,
      payload,
    });

  return { server, call, rows, reopened, requests: recorded.requests };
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

function startedLines(requests: ReturnType<typeof scene>["requests"]) {
  return requests
    .filter(
      (request) => request.method === "POST" && request.path.endsWith("/start"),
    )
    .map((request) => ({
      path: request.path,
      starter: (
        request.body as { startItems?: Record<string, { ref?: string }> }
      ).startItems?.started_by?.ref,
    }));
}

describe("Plan button HTTP routes start the five planning lines (FR-27)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: FIXED_NOW, toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    setAppClientWriteGuard(null);
  });

  it.extend({ spec: "specs/7-feature-planning/spec.md#FR-27" })(
    "starts each button's own line with the signed-in person recorded as starter",
    async () => {
      const finishedCreate = planRun({
        id: "run-create",
        lineId: "plan-create",
        outcome: "completed",
        finishedAt: "2026-10-01T10:00:00.000Z",
      });
      const failedApprove = planRun({
        id: "run-failed",
        lineId: "plan-approve",
        outcome: "failed",
        finishedAt: "2026-10-01T11:00:00.000Z",
      });
      const calls = [
        {
          status: "draft" as const,
          runs: [],
          verb: "drafting",
          payload: { known: "Slow checkout.", createdBy: "ada" },
        },
        {
          status: "draft" as const,
          runs: [finishedCreate],
          verb: "drafting",
          payload: { known: "Slow checkout.", createdBy: "ada" },
        },
        {
          status: "draft" as const,
          runs: [finishedCreate],
          verb: "refine",
          payload: {
            actor: "ada",
            slot: "scope",
            title: "Scope",
            baseHash: "3f9a",
            inputs: {},
            uses: {},
          },
        },
        {
          status: "draft" as const,
          runs: [finishedCreate],
          verb: "refine",
          payload: {
            actor: "ada",
            slot: "prototype",
            title: "Prototype",
            baseHash: "7c1b",
            inputs: {},
            uses: {},
          },
        },
        {
          status: "draft" as const,
          runs: [finishedCreate],
          verb: "prototype",
          payload: { actor: "ada" },
        },
        {
          status: "draft" as const,
          runs: [],
          verb: "validate",
          payload: { actor: "ada" },
        },
        {
          status: "draft" as const,
          runs: [finishedCreate],
          verb: "approve",
          payload: { approvedBy: "ada" },
        },
        {
          status: "approved" as const,
          runs: [failedApprove],
          verb: "spec-work",
          payload: { createdBy: "ada" },
        },
      ];
      const results = [];

      for (const press of calls) {
        const current = scene(press.status, { runs: press.runs });
        const reply = await current.call(press.verb, press.payload);

        results.push({
          statusCode: reply.statusCode,
          started: startedLines(current.requests),
          starterKind: current.rows.map((row) => ({
            startKind: row.startKind,
            actorGithubId: row.actorGithubId,
          })),
        });
      }

      expect(results).toEqual([
        {
          statusCode: 202,
          started: [
            {
              path: "/assembly-lines/plan-create/start",
              starter: "person:4242",
            },
          ],
          starterKind: [{ startKind: "person", actorGithubId: 4242 }],
        },
        {
          statusCode: 202,
          started: [
            {
              path: "/assembly-lines/plan-create/start",
              starter: "person:4242",
            },
          ],
          starterKind: [{ startKind: "person", actorGithubId: 4242 }],
        },
        {
          statusCode: 202,
          started: [
            {
              path: "/assembly-lines/plan-refine/start",
              starter: "person:4242",
            },
          ],
          starterKind: [{ startKind: "person", actorGithubId: 4242 }],
        },
        {
          statusCode: 202,
          started: [
            {
              path: "/assembly-lines/plan-prototype/start",
              starter: "person:4242",
            },
          ],
          starterKind: [{ startKind: "person", actorGithubId: 4242 }],
        },
        {
          statusCode: 202,
          started: [
            {
              path: "/assembly-lines/plan-prototype/start",
              starter: "person:4242",
            },
          ],
          starterKind: [{ startKind: "person", actorGithubId: 4242 }],
        },
        {
          statusCode: 202,
          started: [
            {
              path: "/assembly-lines/plan-validate/start",
              starter: "person:4242",
            },
          ],
          starterKind: [{ startKind: "person", actorGithubId: 4242 }],
        },
        {
          statusCode: 200,
          started: [
            {
              path: "/assembly-lines/plan-approve/start",
              starter: "person:4242",
            },
          ],
          starterKind: [{ startKind: "person", actorGithubId: 4242 }],
        },
        {
          statusCode: 202,
          started: [
            {
              path: "/assembly-lines/plan-approve/start",
              starter: "person:4242",
            },
          ],
          starterKind: [{ startKind: "person", actorGithubId: 4242 }],
        },
      ]);
    },
  );

  it.extend({ spec: "specs/7-feature-planning/spec.md#FR-27" })(
    "answers 409 'another planning run of this plan is open' to every button while any planning run is open",
    async () => {
      const openRun = planRun({
        id: "run-refine",
        lineId: "plan-refine",
        finishedAt: null,
      });
      const current = scene("draft", {
        runs: [openRun],
        visits: { "run-refine": [planVisit("plan-pass-end", null)] },
      });
      const responses = await Promise.all([
        current.call("drafting", {
          known: "Slow checkout.",
          createdBy: "ada",
        }),
        current.call("refine", {
          actor: "ada",
          slot: "scope",
          title: "Scope",
          baseHash: "3f9a",
          inputs: {},
          uses: {},
        }),
        current.call("prototype", { actor: "ada" }),
        current.call("validate", { actor: "ada" }),
        current.call("approve", { approvedBy: "ada" }),
      ]);

      expect({
        replies: responses.map((res) => ({
          status: res.statusCode,
          error: (res.result as { error?: string }).error,
        })),
        starts: startedLines(current.requests),
      }).toEqual({
        replies: Array(5).fill({
          status: 409,
          error: "another planning run of this plan is open",
        }),
        starts: [],
      });
    },
  );

  it.extend({ spec: "specs/7-feature-planning/spec.md#FR-24.23" })(
    "reopens an approved plan when its plan-approve run reaches plan-handback, and cancels an open plan-approve run on reopen",
    async () => {
      const handback = scene("approved", {
        runs: [planRun({ id: "run-hb", lineId: "plan-approve" })],
        visits: {
          "run-hb": [
            planVisit("spec-findings", { outcome: "success" }),
            planVisit("plan-handback", null),
          ],
        },
      });
      const handbackRes = await handback.server.inject({
        method: "POST",
        url: `/api/plans/${PLAN_ID}/author-waiting`,
        headers: SESSION_HEADERS,
      });

      const inFlight = scene("approved", {
        runs: [planRun({ id: "run-write", lineId: "plan-approve" })],
        visits: { "run-write": [planVisit("write", null)] },
      });
      const reopenRes = await inFlight.call("reopen", { reopenedBy: "ada" });

      expect({
        handbackStatus: handbackRes.statusCode,
        handbackBody: handbackRes.result,
        handbackReopened: handback.reopened,
        reopenStatus: reopenRes.statusCode,
        cancelled: inFlight.requests
          .filter((request) => request.path.endsWith("/cancel"))
          .map((request) => request.path),
      }).toEqual({
        handbackStatus: 200,
        handbackBody: { reopened: true },
        handbackReopened: [PLAN_ID],
        reopenStatus: 200,
        cancelled: ["/assembly-runs/run-write/cancel"],
      });
    },
  );
});
