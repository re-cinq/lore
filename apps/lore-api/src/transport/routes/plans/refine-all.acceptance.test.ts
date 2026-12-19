import Hapi from "@hapi/hapi";
import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BlockJson } from "@re-cinq/planning-document";
import { planWith, textBlock } from "@re-cinq/planning-document/testing";
import {
  planRun,
  planVisit,
  recordedPlanFloor,
} from "@re-cinq/lore-shared/floor/recorded-plan-floor.js";
import { specBranchOf } from "@re-cinq/lore-shared/feature-planning/spec-branch.js";
import { planFloorOf } from "@re-cinq/lore-shared/project/plans/plan-floor.js";
import { memoryRefineAsks } from "@re-cinq/lore-shared/project/plans/refine-asks-memory.js";
import {
  AUTH,
  LEGACY_TOKEN,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { registerBearerScope } from "../../http/bearer-scope.js";
import { settleRefine } from "../../../work/plans/refine-settled.js";
import { planFileRoutes } from "./plan-file.js";
import type { PlanVerbSeams } from "./plan-verbs-for.js";
import { plansRoutes } from "./plans.js";

const originalEnv = { ...process.env };
const REPO = "re-cinq/lore";
const PLAN_ID = "0f3c2a2e-6b1a-4c5e-9d2f-1a2b3c4d5e6f";
const NOTHING_TO_REFINE =
  "nothing to refine: no answered question or resolved thread is waiting";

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

const waitingComment = (commentId: string): BlockJson =>
  textBlock(
    "comment",
    { commentId, resolved: true, used: false },
    "Keep it short.",
  );

const usedComment = (commentId: string): BlockJson =>
  textBlock(
    "comment",
    { commentId, resolved: true, used: true },
    "Keep it short.",
  );

const WHILE_ANALYZING = [
  planVisit("author", { outcome: "success" }),
  planVisit("analyze", null),
];

const REFINE_ONE = {
  actor: "ana",
  slot: "scope",
  title: "In and out of scope",
  baseHash: "3f9a",
  inputs: {},
  uses: {},
};

function scene(
  given: { blocks?: BlockJson[]; running?: boolean; status?: string } = {},
) {
  const recorded = recordedPlanFloor({
    runs: given.running ? [planRun()] : [],
    visits: { "run-open": given.running ? (WHILE_ANALYZING as never) : [] },
  });
  const refineAsks = memoryRefineAsks();
  const livePlan = async () => ({
    meta: { ...PLAN_ROW, status: given.status ?? "draft" } as never,
    blocks: given.blocks ?? [],
  });
  const pool = {
    query: async (text: string) => ({
      rows: text.includes("assembly_runs")
        ? []
        : [{ ...PLAN_ROW, status: given.status ?? "draft" }],
    }),
  } as unknown as Pool;
  const seams: PlanVerbSeams = {
    livePlan,
    floorDeps: {
      floor: planFloorOf(recorded.floor),
      specBranch: async (plan) => specBranchOf(plan),
      baseBranch: () => Promise.resolve("main"),
      specPrState: () => Promise.resolve(null),
      recordRefineAsk: (ask) => refineAsks.record(ask),
      savedStory: async () => undefined,
      pulls: {
        listReviewThreads: async () => [],
        listComments: async () => [],
        listReviews: async () => [],
      },
    },
  };
  const writer = {
    applyOps: async () => [],
    proposeChanges: async () => [],
    failRefine: async () => {},
    finishRefine: async () => {},
  };
  const server = Hapi.server();

  registerBearerScope(server, () => pool);
  server.route([
    ...plansRoutes(() => pool, seams),
    ...planFileRoutes({
      livePlan,
      story: async () => null,
      refineAsks,
      writer,
    }),
  ]);

  const post = (verb: string, payload: object) =>
    server.inject({
      method: "POST",
      url: `/api/repos/${REPO}/plans/${PLAN_ID}/${verb}`,
      headers: AUTH,
      payload,
    });
  const agentView = async () =>
    (
      await server.inject({
        method: "GET",
        url: `/api/plans/${PLAN_ID}/agent-view`,
        headers: AUTH,
      })
    ).result as { refine?: unknown };
  const starts = () =>
    recorded.requests
      .filter(
        (request) =>
          request.method === "POST" && request.path.endsWith("/start"),
      )
      .map((request) => request.path);

  return { post, agentView, starts, refineAsks };
}

const answer = (res: Hapi.ServerInjectResponse) => ({
  status: res.statusCode,
  body: JSON.parse(res.payload) as unknown,
});

describe("Refine all (FR-27)", () => {
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("starts one plan-refine run and lists the intent and scope sections in the agent view when both hold a resolved thread", async () => {
    const current = scene({
      blocks: planWith("feature", {
        intent: [waitingComment("c1")],
        scope: [waitingComment("c2")],
      }),
    });

    const res = await current.post("refine-all", { actor: "ana" });

    expect({
      reply: answer(res),
      starts: current.starts(),
      view: (await current.agentView()).refine,
    }).toEqual({
      reply: {
        status: 202,
        body: { run_id: "run-new", sections: ["intent", "scope"] },
      },
      starts: ["/assembly-lines/plan-refine/start"],
      view: {
        sections: [
          { slot: "intent", title: expect.any(String) },
          { slot: "scope", title: expect.any(String) },
        ],
        slot: "intent",
        title: expect.any(String),
        brief: expect.stringContaining("slot:scope"),
      },
    });
  });

  it("marks both sections' inputs used and clears the ask when the pass ends with success", async () => {
    const current = scene({
      blocks: planWith("feature", {
        intent: [waitingComment("c1")],
        scope: [waitingComment("c2")],
      }),
    });

    await current.post("refine-all", { actor: "ana" });
    const finished: unknown[] = [];

    const settled = await settleRefine(
      PLAN_ID,
      { outcome: "success" },
      {
        refineAsks: current.refineAsks,
        writer: {
          finishRefine: async (request) => {
            finished.push(request);
          },
          failRefine: async () => {},
        },
      },
    );

    expect({
      settled,
      finished,
      pending: await current.refineAsks.pending(PLAN_ID),
    }).toEqual({
      settled: { settled: true, slots: ["intent", "scope"] },
      finished: [
        {
          planId: PLAN_ID,
          slot: "intent",
          uses: { questions: [], comments: ["c1"] },
        },
        {
          planId: PLAN_ID,
          slot: "scope",
          uses: { questions: [], comments: ["c2"] },
        },
      ],
      pending: null,
    });
  });

  it("answers 409 with the nothing-to-refine message and starts no run when no section holds an unused answer or resolved thread", async () => {
    const current = scene({
      blocks: planWith("feature", {
        intent: [usedComment("c1")],
        scope: [textBlock("paragraph", {}, "Only the web checkout.")],
      }),
    });

    const res = await current.post("refine-all", { actor: "ana" });

    expect({ reply: answer(res), starts: current.starts() }).toEqual({
      reply: { status: 409, body: { error: NOTHING_TO_REFINE } },
      starts: [],
    });
  });

  it("never lists the Prototype section, whose resolved comment keeps its own Refine", async () => {
    const current = scene({
      blocks: planWith("feature", {
        prototype: [waitingComment("c1")],
        scope: [waitingComment("c2")],
      }),
    });

    const res = await current.post("refine-all", { actor: "ana" });

    expect(answer(res)).toEqual({
      status: 202,
      body: { run_id: "run-new", sections: ["scope"] },
    });
  });

  it("answers 409 nothing to refine when only the Prototype section holds a resolved comment", async () => {
    const current = scene({
      blocks: planWith("feature", { prototype: [waitingComment("c1")] }),
    });

    const res = await current.post("refine-all", { actor: "ana" });

    expect({ reply: answer(res), starts: current.starts() }).toEqual({
      reply: { status: 409, body: { error: NOTHING_TO_REFINE } },
      starts: [],
    });
  });

  it("records a one-entry sections list for a single Refine of scope and answers it in the agent view as sections and as slot and title", async () => {
    const current = scene();

    const res = await current.post("refine", REFINE_ONE);

    expect({
      reply: answer(res),
      view: (await current.agentView()).refine,
    }).toEqual({
      reply: { status: 202, body: { slot: "scope" } },
      view: {
        sections: [{ slot: "scope", title: "In and out of scope" }],
        slot: "scope",
        title: "In and out of scope",
        brief: expect.stringContaining("slot:scope"),
      },
    });
  });

  it("answers 409 with the open run's reason and starts nothing when a planning run of the plan is open", async () => {
    const current = scene({
      running: true,
      blocks: planWith("feature", { intent: [waitingComment("c1")] }),
    });

    const res = await current.post("refine-all", { actor: "ana" });

    expect({ reply: answer(res), starts: current.starts() }).toEqual({
      reply: {
        status: 409,
        body: {
          error: "another planning run of this plan is open",
          runId: "run-open",
          run_id: "run-open",
        },
      },
      starts: [],
    });
  });
});
