import { describe, expect, it } from "vitest";
import type { Report, RunView, VisitView } from "@re-cinq/floor-client";
import {
  planRun,
  planVisit,
  recordedPlanFloor,
} from "../../floor/recorded-plan-floor.js";
import type { FloorPlanDeps } from "./floor-plan-line.js";
import { floorPlanLineState, visitParkedOnSpecPr } from "./floor-plan-runs.js";
import { floorPlanVerbs } from "./floor-plan-verbs.js";
import { planFloorOf } from "./plan-floor.js";
import type { RefineAsk } from "./refine-asks.js";
import { specBranchOf } from "./spec-branch.js";

const DRAFT = {
  id: "p1",
  repo: "re-cinq/lore",
  title: "Faster checkout",
  status: "draft",
};
const APPROVED = { ...DRAFT, status: "approved" };
const MARKDOWN = `# Faster checkout

Checkout is slow.
`;
const SUCCESS: Report = { outcome: "success" };
const SPEC_PR_URL = "https://github.com/re-cinq/lore/pull/12";

const REFINE_SCOPE = {
  actor: "ada",
  slot: "scope",
  title: "Scope",
  baseHash: "3f9a",
  inputs: {},
  uses: { answers: ["a1"] },
};
const REFINE_PROTOTYPE = {
  actor: "ada",
  slot: "prototype",
  title: "Prototype",
  baseHash: "7c1b",
  inputs: {},
  uses: {},
};

type Verbs = ReturnType<typeof setup>["verbs"];

function setup(
  given: {
    runs?: RunView[];
    visits?: Record<string, VisitView[]>;
    specPrState?: "open" | "closed" | "merged" | null;
  } = {},
) {
  const recorded = recordedPlanFloor({
    runs: given.runs ?? [],
    visits: given.visits ?? {},
  });
  const asks: RefineAsk[] = [];
  const deps: FloorPlanDeps = {
    floor: planFloorOf(recorded.floor),
    specBranch: async (plan) => specBranchOf(plan),
    baseBranch: () => Promise.resolve("main"),
    specPrState: () => Promise.resolve(given.specPrState ?? null),
    pulls: {
      listReviewThreads: async () => [],
      listComments: async () => [],
      listReviews: async () => [],
    },
    savedStory: async () => undefined,
    recordRefineAsk: async (ask) => {
      asks.push(ask);
    },
    startedBy: 4242,
  };
  const verbs = floorPlanVerbs(deps, async () => ({
    planMarkdown: MARKDOWN,
  }));

  return { recorded, asks, verbs };
}

function startedLines(recorded: ReturnType<typeof recordedPlanFloor>) {
  return recorded.requests
    .filter(
      (request) => request.method === "POST" && request.path.endsWith("/start"),
    )
    .map((request) => ({
      path: request.path,
      body: request.body as {
        entry?: string;
        startItems?: Record<string, { ref?: string }>;
      },
    }));
}

function eventNames(recorded: ReturnType<typeof recordedPlanFloor>) {
  return recorded.requests
    .filter(
      (request) => request.method === "POST" && request.path === "/events",
    )
    .map((request) => (request.body as { name?: string }).name);
}

describe("Five planning lines per plan button (FR-27)", () => {
  it.extend({ spec: "specs/7-feature-planning/spec.md#FR-27" })(
    "starts each button's own line with started_by person:4242 and never reports to author",
    async () => {
      const finishedCreate = planRun({
        id: "run-done",
        lineId: "plan-create",
        outcome: "completed",
        finishedAt: "2026-10-01T10:00:00.000Z",
      });
      const presses = [
        {
          scene: setup(),
          press: (verbs: Verbs) =>
            verbs.draft(DRAFT, { known: "Slow checkout.", createdBy: "ada" }),
        },
        {
          scene: setup({ runs: [finishedCreate] }),
          press: (verbs: Verbs) =>
            verbs.draft(DRAFT, { known: "Slow checkout.", createdBy: "ada" }),
        },
        {
          scene: setup({ runs: [finishedCreate] }),
          press: (verbs: Verbs) => verbs.refine(DRAFT, REFINE_SCOPE),
        },
        {
          scene: setup({ runs: [finishedCreate] }),
          press: (verbs: Verbs) => verbs.refine(DRAFT, REFINE_PROTOTYPE),
        },
        {
          scene: setup({ runs: [finishedCreate] }),
          press: (verbs: Verbs) => verbs.sketch(DRAFT, "ada"),
        },
        {
          scene: setup(),
          press: (verbs: Verbs) => verbs.validate(DRAFT, "ada"),
        },
        {
          scene: setup({ runs: [finishedCreate] }),
          press: (verbs: Verbs) => verbs.handOverApproved(APPROVED, "ada"),
        },
        {
          scene: setup({
            runs: [
              planRun({
                id: "run-failed",
                lineId: "plan-approve",
                outcome: "failed",
                finishedAt: "2026-10-01T11:00:00.000Z",
              }),
            ],
          }),
          press: (verbs: Verbs) => verbs.startSpecWork(APPROVED),
        },
      ];

      for (const { scene, press } of presses) {
        await press(scene.verbs);
      }

      const scenes = presses.map(({ scene }) => scene);
      const [, , refine, refineProto] = scenes;
      const starts = scenes.flatMap((scene) =>
        startedLines(scene.recorded).map((call) => ({
          path: call.path,
          starter: call.body.startItems?.started_by?.ref,
          entry: call.body.entry,
        })),
      );

      expect({
        starts,
        asksRecorded: [refine.asks.length, refineProto.asks.length],
        eventsPosted: scenes.flatMap((scene) => eventNames(scene.recorded)),
      }).toEqual({
        starts: [
          {
            path: "/assembly-lines/plan-create/start",
            starter: "person:4242",
            entry: undefined,
          },
          {
            path: "/assembly-lines/plan-create/start",
            starter: "person:4242",
            entry: undefined,
          },
          {
            path: "/assembly-lines/plan-refine/start",
            starter: "person:4242",
            entry: undefined,
          },
          {
            path: "/assembly-lines/plan-prototype/start",
            starter: "person:4242",
            entry: "sketch",
          },
          {
            path: "/assembly-lines/plan-prototype/start",
            starter: "person:4242",
            entry: "sketch",
          },
          {
            path: "/assembly-lines/plan-validate/start",
            starter: "person:4242",
            entry: undefined,
          },
          {
            path: "/assembly-lines/plan-approve/start",
            starter: "person:4242",
            entry: "analyse-specs",
          },
          {
            path: "/assembly-lines/plan-approve/start",
            starter: "person:4242",
            entry: "analyse-specs",
          },
        ],
        asksRecorded: [1, 1],
        eventsPosted: [],
      });
    },
  );

  it.extend({ spec: "specs/7-feature-planning/spec.md#FR-27" })(
    "refuses any press while a planning run of the plan is open and starts nothing",
    async () => {
      const openRun = planRun({
        id: "run-validate",
        lineId: "plan-validate",
        finishedAt: null,
      });
      const scene = setup({
        runs: [openRun],
        visits: { "run-validate": [planVisit("plan-findings", null)] },
      });
      const calls = [
        () =>
          scene.verbs.draft(DRAFT, {
            known: "Slow checkout.",
            createdBy: "ada",
          }),
        () => scene.verbs.refine(DRAFT, REFINE_SCOPE),
        () => scene.verbs.sketch(DRAFT, "ada"),
        () => scene.verbs.validate(DRAFT, "ada"),
        () => scene.verbs.startSpecWork(APPROVED),
      ];
      const errors: string[] = [];

      for (const call of calls) {
        await call().catch((err: Error) => errors.push(err.message));
      }
      const approval = await scene.verbs.approvalDecision(DRAFT);

      expect({
        errors,
        approval,
        writes: scene.recorded.requests.filter(
          (request) => request.method === "POST",
        ),
      }).toEqual({
        errors: Array(5).fill("another planning run of this plan is open"),
        approval: {
          kind: "refused",
          reason: "another planning run of this plan is open",
        },
        writes: [],
      });
    },
  );

  it.extend({ spec: "specs/7-feature-planning/spec.md#FR-18" })(
    "finds plan-approve by subject for handback reopening, PR merge, and Reopen",
    async () => {
      const handbackScene = setup({
        runs: [planRun({ id: "run-hb", lineId: "plan-approve" })],
        visits: {
          "run-hb": [
            planVisit("analyse-specs", { outcome: "changes_requested" }),
            planVisit("plan-handback", null),
          ],
        },
      });
      const reopenedIds: string[] = [];
      const reopened = await handbackScene.verbs.openForAuthor(
        APPROVED,
        async (planId) => void reopenedIds.push(planId),
      );

      const mergedScene = setup({
        runs: [planRun({ id: "run-pr", lineId: "plan-approve" })],
        visits: {
          "run-pr": [
            planVisit("open-spec-pr", {
              outcome: "success",
              produced: { pr_url: SPEC_PR_URL },
            }),
            planVisit("merged", null),
          ],
        },
      });
      const parkedMerged = await visitParkedOnSpecPr(
        planFloorOf(mergedScene.recorded.floor),
        { repo: "re-cinq/lore", prNumber: 12 },
      );
      const line = await floorPlanLineState(
        planFloorOf(mergedScene.recorded.floor),
        { repo: "re-cinq/lore", planId: "p1" },
      );

      await mergedScene.verbs.reopen(APPROVED, "ada");

      expect({
        reopened,
        reopenedIds,
        parkedVisit: parkedMerged?.visitId,
        linePr: line?.prNumber,
        reopenEvents: eventNames(mergedScene.recorded),
      }).toEqual({
        reopened: true,
        reopenedIds: ["p1"],
        parkedVisit: "visit-merged",
        linePr: 12,
        reopenEvents: ["station_run.reported"],
      });
    },
  );

  it.extend({ spec: "specs/7-feature-planning/spec.md#FR-26" })(
    "cancels a legacy feature-planning run waiting on author and carries its story to the new line, while one waiting on merged still finishes on merge",
    async () => {
      const legacyAuthor = planRun({
        id: "run-legacy-author",
        lineId: "feature-planning",
        startItems: {
          repo: {
            kind: "git",
            ref: "github.com/re-cinq/lore@lore/feature-planning/p1",
            by: "lore",
          },
          plan_id: { kind: "value", ref: "p1", by: "lore" },
          story_issue: { kind: "value", ref: "42", by: "lore" },
        },
      });
      const authorScene = setup({
        runs: [legacyAuthor],
        visits: {
          "run-legacy-author": [
            planVisit("analyze", SUCCESS),
            planVisit("author", null),
          ],
        },
      });

      await authorScene.verbs.validate(DRAFT, "ada");

      const legacyMerged = planRun({
        id: "run-legacy-merged",
        lineId: "feature-planning",
      });
      const mergedScene = setup({
        runs: [legacyMerged],
        visits: {
          "run-legacy-merged": [
            planVisit("open-spec-pr", {
              outcome: "success",
              produced: { pr_url: SPEC_PR_URL },
            }),
            planVisit("merged", null),
          ],
        },
      });
      const parked = await visitParkedOnSpecPr(
        planFloorOf(mergedScene.recorded.floor),
        { repo: "re-cinq/lore", prNumber: 12 },
      );

      expect({
        cancelled: authorScene.recorded.requests
          .filter((request) => request.path.endsWith("/cancel"))
          .map((request) => ({
            path: request.path,
            reason: (request.body as { reason?: string }).reason,
          })),
        started: startedLines(authorScene.recorded).map((call) => ({
          path: call.path,
          story: call.body.startItems?.story_issue?.ref,
        })),
        legacyMergedVisit: parked?.visitId,
      }).toEqual({
        cancelled: [
          {
            path: "/assembly-runs/run-legacy-author/cancel",
            reason: "redrawn on the current planning line",
          },
        ],
        started: [
          {
            path: "/assembly-lines/plan-validate/start",
            story: "42",
          },
        ],
        legacyMergedVisit: "visit-merged",
      });
    },
  );
});
