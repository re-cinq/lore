import { planFloorOf } from "@re-cinq/lore-shared/project/plans/plan-floor.js";
import Hapi from "@hapi/hapi";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  planRun,
  planVisit,
  recordedPlanFloor,
} from "@re-cinq/lore-shared/floor/recorded-plan-floor.js";
import {
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { planVerbsFor, type PlanVerbSeams } from "./plan-verbs-for.js";
import {
  planLifecycleRoutes,
  type PlanLifecyclePorts,
} from "./plan-lifecycle.js";
import { plansRoutes } from "./plans.js";
import { specBranchOf } from "@re-cinq/lore-shared/feature-planning/spec-branch.js";
import type { SavedStory } from "@re-cinq/lore-shared/project/plans/plan-stories.js";

const originalEnv = { ...process.env };
const REPO = "re-cinq/lore";
const PLAN_ID = "0f3c2a2e-6b1a-4c5e-9d2f-1a2b3c4d5e6f";
const SUCCESS = { outcome: "success" };

const PLAN_ROW = {
  id: PLAN_ID,
  repo: REPO,
  title: "Faster checkout",
  type: "feature",
  template_version: 1,
  status: "draft",
  approval: null,
  current_version: 1,
  created_by: "ana",
  created_at: new Date("2026-09-24T10:00:00Z"),
  updated_at: new Date("2026-09-24T10:00:00Z"),
};

const ON_AUTHOR = [
  planVisit("analyze", SUCCESS),
  planVisit("plan-pass-end", SUCCESS),
  planVisit("author", null),
];
const WHILE_ANALYZING = [
  planVisit("author", SUCCESS),
  planVisit("analyze", null),
];

const REFINE = {
  actor: "ana",
  slot: "intent",
  title: "Intent",
  baseHash: "3f9a",
  inputs: {},
  uses: {},
};

function subject(
  given: {
    runs?: boolean;
    visits?: object[];
    status?: string;
    savedStory?: SavedStory;
  } = {},
) {
  const recorded = recordedPlanFloor({
    runs: given.runs === false ? [] : [planRun()],
    visits: { "run-open": (given.visits ?? []) as never },
  });
  const reopened: string[] = [];
  const pool = {
    query: async (text: string) => ({
      rows: text.includes("assembly_runs")
        ? []
        : [{ ...PLAN_ROW, status: given.status ?? "draft" }],
    }),
  } as unknown as Pool;
  const seams: PlanVerbSeams = {
    livePlan: async () => ({
      meta: { ...PLAN_ROW, status: "draft" } as never,
      blocks: [],
    }),
    floorDeps: {
      floor: planFloorOf(recorded.floor),
      specBranch: async (plan) => specBranchOf(plan),
      baseBranch: () => Promise.resolve("main"),
      specPrState: () => Promise.resolve(null),
      recordRefineAsk: () => Promise.resolve(),
      savedStory: async () => given.savedStory,
      pulls: {
        listReviewThreads: async () => [],
        listComments: async () => [],
        listReviews: async () => [],
      },
    },
  };
  const server = Hapi.server();

  registerBearerScope(server, () => pool);
  server.route([
    ...plansRoutes(() => pool, seams),
    ...planLifecycleRoutes({
      service: {
        reopenPlan: async (planId: string) => (reopened.push(planId), PLAN_ROW),
      } as unknown as PlanLifecyclePorts["service"],
      getPool: () => pool,
      ...seams,
    }),
  ]);

  return { server, requests: recorded.requests, reopened };
}

const post = (server: Hapi.Server, path: string, payload: object) =>
  server.inject({
    method: "POST",
    url: `/api/repos/${REPO}/plans/${PLAN_ID}/${path}`,
    headers: AUTH,
    payload,
  });

const answer = (res: Hapi.ServerInjectResponse) => ({
  status: res.statusCode,
  body: JSON.parse(res.payload) as unknown,
});

const writes = (requests: { method: string; path: string }[]) =>
  requests
    .filter((request) => request.method === "POST")
    .map((request) => request.path);

describe("the plan routes on a plan the floor holds", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("answers drafting with 202 and the run it started when neither store holds a run for the plan", async () => {
    const { server, requests } = subject({ runs: false });

    const res = await post(server, "drafting", {
      known: "Slow.",
      createdBy: "ana",
    });

    expect(answer(res)).toEqual({ status: 202, body: { task_id: "run-new" } });
    expect(writes(requests)).toEqual([
      "/blobs",
      "/assembly-lines/plan-create/start",
    ]);
  });

  it("starts the run with story_issue 12 when drafting a plan with story 12 saved", async () => {
    const { server, requests } = subject({
      runs: false,
      savedStory: { issueNumber: 12 },
    });

    const res = await post(server, "drafting", {
      known: "Slow.",
      createdBy: "ana",
    });

    expect(answer(res)).toEqual({ status: 202, body: { task_id: "run-new" } });
    expect(requests.at(-1)?.body).toMatchObject({
      startItems: { story_issue: { kind: "value", ref: "12" } },
    });
  });

  it("answers refine with 202 and starts plan-refine in place of the legacy run waiting on author", async () => {
    const { server, requests } = subject({ visits: ON_AUTHOR });

    const res = await post(server, "refine", REFINE);

    expect(answer(res)).toEqual({ status: 202, body: { slot: "intent" } });
    expect(writes(requests)).toEqual([
      "/assembly-runs/run-open/cancel",
      "/blobs",
      "/assembly-lines/plan-refine/start",
    ]);
  });

  it("answers refine with 409 while a planning run of the plan is open", async () => {
    const { server, requests } = subject({ visits: WHILE_ANALYZING });

    const res = await post(server, "refine", REFINE);

    expect(answer(res)).toEqual({
      status: 409,
      body: {
        error: "another planning run of this plan is open",
        runId: "run-open",
        run_id: "run-open",
      },
    });
    expect(writes(requests)).toEqual([]);
  });

  it("answers approve with 409 while a planning run is open, before the plan's status could flip", async () => {
    const { server } = subject({ visits: WHILE_ANALYZING });

    const res = await post(server, "approve", { approvedBy: "ana" });

    expect(answer(res)).toEqual({
      status: 409,
      body: { error: "another planning run of this plan is open" },
    });
  });

  it("answers validate with 202 and the plan-validate run it started", async () => {
    const { server, requests } = subject({ visits: ON_AUTHOR });

    const res = await post(server, "validate", { actor: "gedaiu" });

    expect(answer(res)).toEqual({ status: 202, body: { run_id: "run-open" } });
    expect(writes(requests)).toEqual([
      "/assembly-runs/run-open/cancel",
      "/assembly-lines/plan-validate/start",
    ]);
  });

  it("answers prototype with 202 and starts plan-prototype in place of the legacy run waiting on author", async () => {
    const { server, requests } = subject({ visits: ON_AUTHOR });

    const res = await post(server, "prototype", { actor: "gedaiu" });

    expect({ answer: answer(res), writes: writes(requests) }).toEqual({
      answer: { status: 202, body: { run_id: "run-open" } },
      writes: [
        "/assembly-runs/run-open/cancel",
        "/blobs",
        "/assembly-lines/plan-prototype/start",
      ],
    });
  });

  it("answers prototype with 202 and run-new when the plan has no planning run", async () => {
    const { server, requests } = subject({ runs: false });

    const res = await post(server, "prototype", { actor: "gedaiu" });

    expect({ answer: answer(res), start: requests.at(-1)?.body }).toMatchObject(
      {
        answer: { status: 202, body: { run_id: "run-new" } },
        start: { entry: "sketch" },
      },
    );
  });

  it("answers prototype with 409 while a planning run of the plan is open", async () => {
    const { server, requests } = subject({ visits: WHILE_ANALYZING });

    const res = await post(server, "prototype", { actor: "gedaiu" });

    expect({ answer: answer(res), writes: writes(requests) }).toEqual({
      answer: {
        status: 409,
        body: {
          error: "another planning run of this plan is open",
          runId: "run-open",
          run_id: "run-open",
        },
      },
      writes: [],
    });
  });

  it("answers spec-rework with 409 for a plan with no planning run", async () => {
    const { server, requests } = subject({ runs: false, status: "approved" });

    const res = await post(server, "spec-rework", { actor: "gedaiu" });

    expect(answer(res)).toEqual({
      status: 409,
      body: { error: "the spec PR is not waiting for review" },
    });
    expect(writes(requests)).toEqual([]);
  });

  it("answers validate with 404 for the plan asked for under another repo", async () => {
    const { server } = subject({ visits: ON_AUTHOR });

    const res = await server.inject({
      method: "POST",
      url: `/api/repos/re-cinq/other/plans/${PLAN_ID}/validate`,
      headers: AUTH,
      payload: { actor: "gedaiu" },
    });

    expect(res.statusCode).toBe(404);
  });

  it("reopens an approved plan whose floor run waits on its author when author-waiting is asked", async () => {
    const { server, reopened } = subject({
      visits: ON_AUTHOR,
      status: "approved",
    });

    const res = await post(server, "author-waiting", {});

    expect(answer(res)).toEqual({ status: 200, body: { reopened: true } });
    expect(reopened).toEqual([PLAN_ID]);
  });

  it("reopens an approved plan whose floor run waits on its author when author-waiting is asked by plan id alone", async () => {
    const { server, reopened } = subject({
      visits: ON_AUTHOR,
      status: "approved",
    });

    const res = await server.inject({
      method: "POST",
      url: `/api/plans/${PLAN_ID}/author-waiting`,
      headers: AUTH,
      payload: {},
    });

    expect({ answer: answer(res), reopened }).toEqual({
      answer: { status: 200, body: { reopened: true } },
      reopened: [PLAN_ID],
    });
  });
});

describe("the plan verbs of re-cinq/lore", () => {
  it("refuse to draft acme/other's plan with 404 and ask the floor nothing", async () => {
    const recorded = recordedPlanFloor();
    const verbs = await planVerbsFor(REPO, {
      livePlan: async () => ({ meta: PLAN_ROW as never, blocks: [] }),
      floorDeps: {
        floor: planFloorOf(recorded.floor),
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
    });

    await expect(
      verbs.draft(
        {
          id: PLAN_ID,
          repo: "acme/other",
          title: "Elsewhere",
          status: "draft",
        },
        { known: "", createdBy: "ana" },
      ),
    ).rejects.toMatchObject({
      output: { statusCode: 404 },
      message: "plan not found",
    });
    expect(recorded.requests).toEqual([]);
  });
});

describe("the plan verbs on a deployment with no floor", () => {
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("answer 503, naming the floor as what is missing", async () => {
    delete process.env.FLOOR_API_URL;

    await expect(
      planVerbsFor(REPO, {
        livePlan: async () => ({ meta: PLAN_ROW as never, blocks: [] }),
      }),
    ).rejects.toMatchObject({
      output: { statusCode: 503 },
      message: "plans need the external floor, and this deployment has none",
    });
  });
});

describe("the user story a run started from the plan page carries", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("starts the run with story_issue 12 when a refine with no round waiting finds story 12 saved", async () => {
    const { server, requests } = subject({
      runs: false,
      savedStory: { issueNumber: 12 },
    });

    const res = await post(server, "refine", REFINE);

    expect(res.statusCode).toBe(202);
    expect(requests.at(-1)?.body).toMatchObject({
      startItems: { story_issue: { kind: "value", ref: "12" } },
    });
  });

  it("starts the spec pass with story_issue 12 when story 12 is saved on the approved plan", async () => {
    const { server, requests } = subject({
      runs: false,
      status: "approved",
      savedStory: { issueNumber: 12 },
    });

    const res = await post(server, "spec-work", { createdBy: "ana" });

    expect(res.statusCode).toBe(202);
    expect(requests.at(-1)?.body).toMatchObject({
      startItems: { story_issue: { kind: "value", ref: "12" } },
    });
  });
});
