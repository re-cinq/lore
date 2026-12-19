import { describe, expect, it } from "vitest";
import {
  askFloorRefine,
  reworkFloorSpec,
  sketchFloorPlan,
  validateFloorPlan,
} from "./floor-plan-by-hand.js";
import { floorPlanVerbs } from "./floor-plan-verbs.js";
import type { Report, RunView, VisitView } from "@re-cinq/floor-client";
import {
  PLAN_BLOB_HASH,
  planRun,
  planVisit,
  recordedPlanFloor,
} from "../../floor/recorded-plan-floor.js";
import type { FloorRequest } from "../../floor/recorded-floor.js";
import {
  approveFloorPlan,
  decideFloorApproval,
  reopenFloorPlan,
  startFloorDrafting,
  startFloorSpecWork,
  type FloorPlanDeps,
} from "./floor-plan-line.js";
import { planFloorOf } from "./plan-floor.js";
import type { RefineAsk } from "./refine-asks.js";
import type { SavedStory } from "./plan-stories.js";
import type { SpecReviewReads } from "./spec-rework.js";
import { specBranchOf } from "./spec-branch.js";

const DRAFT = {
  id: "p1",
  repo: "re-cinq/lore",
  title: "Faster checkout",
  status: "draft",
};
const APPROVED = { ...DRAFT, status: "approved" };
const MARKDOWN = "# Faster checkout\n\nCheckout is slow.\n";
const BRIEF = 'Draft the plan "Widget" in plan.md.';
const BRIEFED = `repo: "re-cinq/lore"\n${BRIEF}`;
const SUCCESS: Report = { outcome: "success" };
const PLANNING_RUN_OPEN = "another planning run of this plan is open";
const REDRAWN_CANCEL = {
  method: "POST",
  path: "/assembly-runs/run-open/cancel",
  body: { reason: "redrawn on the current planning line" },
};
const SPEC_PR_URL = "https://github.com/re-cinq/lore/pull/12";

const REFINE = {
  actor: "ana",
  slot: "intent",
  title: "Intent",
  baseHash: "3f9a",
  inputs: {},
  uses: { answers: ["a1"] },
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
const WHILE_WRITING = [planVisit("author", SUCCESS), planVisit("write", null)];
const ON_MERGED = [
  planVisit("author", SUCCESS),
  planVisit("open-spec-pr", {
    outcome: "success",
    produced: { pr_url: SPEC_PR_URL },
  }),
  planVisit("merged", null),
];

const MERGED_SPEC_PR = [
  planVisit("open-spec-pr", {
    outcome: "success",
    produced: { pr_url: "https://github.com/re-cinq/lore/pull/7" },
  }),
  planVisit("merged", SUCCESS),
];
const REOPENED_WITH_OPEN_PR = [
  planVisit("open-spec-pr", {
    outcome: "success",
    produced: { pr_url: "https://github.com/re-cinq/lore/pull/9" },
  }),
  planVisit("merged", { outcome: "changes_requested" }),
  planVisit("author", null),
];

const REVIEWED: SpecReviewReads = {
  listReviewThreads: async () => [],
  listComments: async () => [],
  listReviews: async () =>
    [
      { id: 9, state: "CHANGES_REQUESTED", body: "Split FR3.", user: "ana" },
    ] as never,
};
const SILENT: SpecReviewReads = {
  listReviewThreads: async () => [],
  listComments: async () => [],
  listReviews: async () => [],
};

function scene(
  given: {
    runs?: RunView[];
    visits?: VisitView[];
    pulls?: SpecReviewReads;
    specPrState?: "open" | "closed" | "merged" | null;
    savedStory?: SavedStory;
  } = {},
) {
  const recorded = recordedPlanFloor({
    runs: given.runs ?? [planRun()],
    visits: { "run-open": given.visits ?? [] },
  });
  const branchesFor: string[] = [];
  const asks: RefineAsk[] = [];
  const specPrsRead: number[] = [];
  const deps: FloorPlanDeps = {
    floor: planFloorOf(recorded.floor),
    specBranch: async (plan) => (branchesFor.push(plan.id), specBranchOf(plan)),
    baseBranch: () => Promise.resolve("main"),
    specPrState: async (_repo, prNumber) => (
      specPrsRead.push(prNumber),
      given.specPrState ?? null
    ),
    pulls: given.pulls ?? REVIEWED,
    savedStory: async () => given.savedStory,
    recordRefineAsk: async (ask) => {
      asks.push(ask);
    },
  };

  return {
    deps,
    requests: recorded.requests,
    branchesFor,
    asks,
    specPrsRead,
  };
}

const NO_RUN = { runs: [] };
const FINISHED = planRun({
  outcome: "success",
  finishedAt: "2026-10-01T10:00:00.000Z",
});

function posts(requests: FloorRequest[]): FloorRequest[] {
  return requests.filter((request) => request.method === "POST");
}

function startedItem(requests: FloorRequest[], name: string): unknown {
  const body = posts(requests).at(-1)?.body as {
    startItems?: Record<string, unknown>;
  };

  return body?.startItems?.[name];
}

function startedDescription(requests: FloorRequest[]): string {
  const body = posts(requests).at(-1)?.body as {
    startItems?: { description?: { ref?: string } };
  };

  return body?.startItems?.description?.ref ?? "";
}

function reported(visitId: string, report: Report, by?: string): FloorRequest {
  return {
    method: "POST",
    path: "/events",
    body: {
      name: "station_run.reported",
      payload: {
        visitId,
        worker: "lore",
        report,
        ...(by ? { reportedBy: by } : {}),
      },
      dedupeKey: `station_run.reported:${visitId}`,
    },
  };
}

function started(entry?: string, line = "plan-create"): FloorRequest {
  return {
    method: "POST",
    path: `/assembly-lines/${line}/start`,
    body: {
      repo: "github.com/re-cinq/lore",
      startItems: {
        repo: {
          kind: "git",
          ref: "github.com/re-cinq/lore@lore/feature-planning/p1",
          by: "lore",
        },
        base: {
          kind: "git",
          ref: "github.com/re-cinq/lore@main",
          by: "lore",
        },
        plan_id: { kind: "value", ref: "p1", by: "lore" },
        plan_title: { kind: "value", ref: "Faster checkout", by: "lore" },
        plan_md: { kind: "file", ref: PLAN_BLOB_HASH, by: "lore" },
        description: { kind: "value", ref: BRIEFED, by: "lore" },
        started_by: { kind: "value", ref: "schedule", by: "lore" },
      },
      ...(entry ? { entry } : {}),
    },
  };
}

describe("startFloorDrafting", () => {
  it("cancels a legacy run waiting on author as redrawn and starts plan-create in its place", async () => {
    const { deps, requests } = scene({ visits: ON_AUTHOR });

    await startFloorDrafting(deps, {
      plan: DRAFT,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(posts(requests).map((post) => post.path)).toEqual([
      REDRAWN_CANCEL.path,
      "/blobs",
      "/assembly-lines/plan-create/start",
    ]);
    expect(posts(requests).at(0)).toEqual(REDRAWN_CANCEL);
  });

  it("stores the plan's markdown as the plan.md blob the agent downloads", async () => {
    const { deps, requests } = scene({ visits: ON_AUTHOR });

    await startFloorDrafting(deps, {
      plan: DRAFT,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(
      posts(requests).find((post) => post.path === "/blobs"),
    ).toMatchObject({
      body: MARKDOWN,
    });
  });

  it("starts plan-create on the plan's spec branch with its id, title and plan.md when no run exists", async () => {
    const { deps, requests, branchesFor } = scene(NO_RUN);

    const runId = await startFloorDrafting(deps, {
      plan: DRAFT,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(runId).toBe("run-new");
    expect(posts(requests).at(-1)).toEqual(started());
    expect(branchesFor).toEqual(["p1"]);
  });

  it("starts a fresh run when the last run finished", async () => {
    const { deps, requests } = scene({ runs: [FINISHED] });

    await startFloorDrafting(deps, {
      plan: DRAFT,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(posts(requests).at(-1)).toEqual(started());
  });

  it("refuses with 409 and starts nothing while its agent is at work", async () => {
    const { deps, requests } = scene({ visits: WHILE_ANALYZING });

    await expect(
      startFloorDrafting(deps, {
        plan: DRAFT,
        planMarkdown: MARKDOWN,
        brief: BRIEF,
      }),
    ).rejects.toMatchObject({
      output: { statusCode: 409 },
      message: PLANNING_RUN_OPEN,
    });
    expect(posts(requests)).toEqual([]);
  });
});

describe("askFloorRefine", () => {
  it("starts plan-refine and records the ask, cancelling a legacy run waiting on author", async () => {
    const { deps, requests, asks } = scene({ visits: ON_AUTHOR });

    await askFloorRefine(deps, {
      plan: DRAFT,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
      sections: [REFINE],
      actor: "ana",
    });

    expect({
      posts: posts(requests).map((post) => post.path),
      asks,
    }).toEqual({
      posts: [
        REDRAWN_CANCEL.path,
        "/blobs",
        "/assembly-lines/plan-refine/start",
      ],
      asks: [
        {
          planId: "p1",
          sections: [
            {
              slot: "intent",
              title: "Intent",
              baseHash: "3f9a",
              inputs: {},
              uses: { answers: ["a1"] },
            },
          ],
          brief: BRIEF,
        },
      ],
    });
  });

  it("carries no refine value in the run's bag, since the ask is read from lore-api", async () => {
    const { deps, requests } = scene({ visits: ON_AUTHOR });

    await askFloorRefine(deps, {
      plan: DRAFT,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
      sections: [REFINE],
      actor: "ana",
    });

    expect(JSON.stringify(posts(requests))).not.toContain("3f9a");
  });

  it("refuses with 409 while an analyze visit is open, so two agents never edit one plan, recording no ask", async () => {
    const { deps, requests, asks } = scene({ visits: WHILE_ANALYZING });

    await expect(
      askFloorRefine(deps, {
        plan: DRAFT,
        planMarkdown: MARKDOWN,
        brief: BRIEF,
        sections: [REFINE],
        actor: "ana",
      }),
    ).rejects.toMatchObject({
      output: { statusCode: 409 },
      message: PLANNING_RUN_OPEN,
    });
    expect({ posts: posts(requests), asks }).toEqual({ posts: [], asks: [] });
  });

  it("sends a Refine of the Prototype section to a plan-prototype run at sketch", async () => {
    const { deps, requests, asks } = scene({ visits: ON_AUTHOR });

    await askFloorRefine(deps, {
      plan: DRAFT,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
      sections: [{ ...REFINE, slot: "prototype", title: "Prototype" }],
      actor: "ana",
    });

    expect({
      post: posts(requests).at(-1),
      asked: asks.at(0)?.sections.map(({ slot }) => slot),
    }).toEqual({
      post: started("sketch", "plan-prototype"),
      asked: ["prototype"],
    });
  });

  it("starts one plan-refine run and records one ask naming the intent and scope sections, when refine all hands it both", async () => {
    const { deps, requests, asks } = scene(NO_RUN);
    const scope = {
      ...REFINE,
      slot: "scope",
      title: "Scope",
      baseHash: "77b1",
    };

    const runId = await askFloorRefine(deps, {
      plan: DRAFT,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
      sections: [REFINE, scope],
      actor: "ana",
    });

    expect({
      runId,
      starts: posts(requests)
        .map((post) => post.path)
        .filter((path) => path.endsWith("/start")),
      slots: asks.map((ask) => ask.sections.map(({ slot }) => slot)),
    }).toEqual({
      runId: "run-new",
      starts: ["/assembly-lines/plan-refine/start"],
      slots: [["intent", "scope"]],
    });
  });

  it("starts a run when the plan has none, since there is no run to start a node on", async () => {
    const { deps, requests, asks } = scene(NO_RUN);

    await askFloorRefine(deps, {
      plan: DRAFT,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
      sections: [REFINE],
      actor: "ana",
    });

    expect({
      started: posts(requests).at(-1)?.path,
      recorded: asks.length,
    }).toEqual({
      started: "/assembly-lines/plan-refine/start",
      recorded: 1,
    });
  });

  it("starts a run in every state but an approved plan and an open planning run, on draft plan p1", async () => {
    const scenes = {
      noRun: NO_RUN,
      specWorkFailed: { runs: [FAILED], visits: AFTER_FAILED_SPECS },
      cancelled: { runs: [CANCELLED], visits: WHILE_ANALYZING },
      delivered: { runs: [FINISHED], visits: DELIVERED },
      specPrOpen: { visits: ON_MERGED },
      whileAnalyzing: { visits: WHILE_ANALYZING },
      settlingThePass: { visits: SETTLING_PASS },
      whileValidating: { visits: WHILE_VALIDATING },
      writingFindings: { visits: WRITING_FINDINGS },
      writingSpecs: { visits: WHILE_WRITING },
      decomposing: { visits: DECOMPOSING },
    };
    const held = `409: ${PLANNING_RUN_OPEN}`;

    expect(await refusalsOf(DRAFT, scenes)).toMatchObject({
      refusals: {
        noRun: "resumed",
        specWorkFailed: "resumed",
        cancelled: "resumed",
        delivered: "resumed",
        specPrOpen: held,
        whileAnalyzing: held,
        settlingThePass: held,
        whileValidating: held,
        writingFindings: held,
        writingSpecs: held,
        decomposing: held,
      },
    });
  });

  it("refuses an approved plan in every state, since approval settles its sections", async () => {
    const scenes = {
      noRun: NO_RUN,
      delivered: { runs: [FINISHED], visits: DELIVERED },
      specPrOpen: { visits: ON_MERGED },
      writingSpecs: { visits: WHILE_WRITING },
    };
    const { refusals } = await refusalsOf(APPROVED, scenes);

    expect(
      Object.values(refusals).every((refusal) => refusal.startsWith("409: ")),
    ).toBe(true);
  });
});

const FAILED = planRun({
  outcome: "failed",
  finishedAt: "2026-10-01T10:00:00.000Z",
});
const CANCELLED = planRun({
  outcome: "cancelled",
  finishedAt: "2026-10-01T10:00:00.000Z",
});
const AFTER_FAILED_SPECS = [
  planVisit("author", SUCCESS),
  planVisit("analyse-specs", { outcome: "failed" }),
];
const DELIVERED = [
  planVisit("author", SUCCESS),
  planVisit("merged", SUCCESS),
  planVisit("decompose", SUCCESS),
];
const SETTLING_PASS = [
  planVisit("analyze", SUCCESS),
  planVisit("plan-pass-end", null),
];
const WHILE_VALIDATING = [
  planVisit("author", SUCCESS),
  planVisit("validate", null),
];
const WRITING_FINDINGS = [
  planVisit("validate", SUCCESS),
  planVisit("plan-findings", null),
];
const DECOMPOSING = [
  planVisit("merged", SUCCESS),
  planVisit("decompose", null),
];

async function refusalsOf(
  plan: typeof DRAFT,
  scenes: Record<string, Parameters<typeof scene>[0]>,
) {
  const answers = await Promise.all(
    Object.entries(scenes).map(async ([state, given]) => {
      const { deps, requests } = scene(given);
      const refusal = await askFloorRefine(deps, {
        plan,
        planMarkdown: MARKDOWN,
        brief: BRIEF,
        sections: [REFINE],
        actor: "ana",
      })
        .then(() => "resumed")
        .catch(
          (error: Error & { output?: { statusCode: number } }) =>
            `${error.output?.statusCode}: ${error.message}`,
        );

      return [state, refusal, posts(requests).length] as const;
    }),
  );

  return {
    refusals: Object.fromEntries(
      answers.map(([state, refusal]) => [state, refusal]),
    ),
    reported: answers.reduce((sum, [, , reported]) => sum + reported, 0),
  };
}

const PLAN_URL = "https://lore.example/repos/re-cinq/lore/plans/p1";
const CITABLE = {
  plan_url: PLAN_URL,
  blocks: [
    {
      id: "b-why",
      slot: "intent",
      kind: "paragraph",
      text: "Checkout is slow.",
      link: `${PLAN_URL}#b-why`,
    },
  ],
};

describe("approveFloorPlan", () => {
  it("cancels a legacy run waiting on author as redrawn and starts plan-approve at analyse-specs", async () => {
    const { deps, requests } = scene({ visits: ON_AUTHOR });

    const decision = await approveFloorPlan(deps, {
      plan: APPROVED,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(decision).toEqual({ kind: "hand-over" });
    expect([posts(requests).at(0), posts(requests).at(-1)]).toEqual([
      REDRAWN_CANCEL,
      started("analyse-specs", "plan-approve"),
    ]);
  });

  it("starts plan-approve with the plan's citable blocks as plan_blocks beside plan.md", async () => {
    const { deps, requests } = scene({ visits: ON_AUTHOR });

    await approveFloorPlan(deps, {
      plan: APPROVED,
      planMarkdown: MARKDOWN,
      citablePlan: CITABLE,
      brief: BRIEF,
    });

    expect({
      blobs: posts(requests)
        .filter((request) => request.path === "/blobs")
        .map((request) => request.body),
      planMd: startedItem(requests, "plan_md"),
      planBlocks: startedItem(requests, "plan_blocks"),
    }).toEqual({
      blobs: [MARKDOWN, JSON.stringify(CITABLE)],
      planMd: { kind: "file", ref: PLAN_BLOB_HASH, by: "lore" },
      planBlocks: { kind: "file", ref: PLAN_BLOB_HASH, by: "lore" },
    });
  });

  it("starts the spec pass with plan_blocks when the floor holds no run", async () => {
    const { deps, requests } = scene(NO_RUN);

    await approveFloorPlan(deps, {
      plan: APPROVED,
      planMarkdown: MARKDOWN,
      citablePlan: CITABLE,
      brief: BRIEF,
    });

    expect(startedItem(requests, "plan_blocks")).toEqual({
      kind: "file",
      ref: PLAN_BLOB_HASH,
      by: "lore",
    });
  });

  it("starts a fresh run entered at analyse-specs when the floor holds no run", async () => {
    const { deps, requests } = scene(NO_RUN);

    const decision = await approveFloorPlan(deps, {
      plan: APPROVED,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(decision).toEqual({ kind: "start-spec-work" });
    expect(posts(requests).at(-1)).toEqual(
      started("analyse-specs", "plan-approve"),
    );
  });

  it("starts a fresh run entered at analyse-specs when the last run finished", async () => {
    const { deps, requests } = scene({ runs: [FINISHED] });

    await approveFloorPlan(deps, {
      plan: APPROVED,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(posts(requests).at(-1)).toEqual(
      started("analyse-specs", "plan-approve"),
    );
  });

  it("sends nothing and answers refused while the agent refines a section", async () => {
    const { deps, requests } = scene({ visits: WHILE_ANALYZING });

    const decision = await approveFloorPlan(deps, {
      plan: APPROVED,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(decision).toEqual({
      kind: "refused",
      reason: PLANNING_RUN_OPEN,
    });
    expect(posts(requests)).toEqual([]);
  });

  it("briefs the fresh pass as an amendment to the specs on main when the plan was reopened after spec PR #7 merged", async () => {
    const { deps, requests } = scene({
      runs: [FINISHED],
      visits: MERGED_SPEC_PR,
      specPrState: "merged",
    });

    await approveFloorPlan(deps, {
      plan: APPROVED,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(startedDescription(requests)).toContain("spec PR #7");
  });

  it("starts plan-approve with the amendment brief while spec PR #9 is still open on the branch", async () => {
    const { deps, requests } = scene({
      visits: REOPENED_WITH_OPEN_PR,
      specPrState: "open",
    });

    await approveFloorPlan(deps, {
      plan: APPROVED,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(startedDescription(requests)).toContain("Spec PR #9 is open");
  });

  it("keeps the approved brief and asks GitHub nothing when the plan reaches its specs for the first time", async () => {
    const { deps, requests, specPrsRead } = scene(NO_RUN);

    await approveFloorPlan(deps, {
      plan: APPROVED,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect({ brief: startedDescription(requests), specPrsRead }).toEqual({
      brief: BRIEFED,
      specPrsRead: [],
    });
  });
});

describe("the round's brief the floor's planning agent is given", () => {
  it('leads the brief with repo: "re-cinq/lore", the repo the agent passes to Lore\'s tools', async () => {
    const { deps, requests } = scene(NO_RUN);

    await startFloorDrafting(deps, {
      plan: DRAFT,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(startedDescription(requests).split("\n")[0]).toBe(
      'repo: "re-cinq/lore"',
    );
  });

  it("names the section the Refine asks about in the brief the agent is given", async () => {
    const { deps, asks } = scene({ visits: ON_AUTHOR });
    const verbs = floorPlanVerbs(deps, async () => ({
      planMarkdown: MARKDOWN,
    }));

    await verbs.refine(DRAFT, REFINE);

    expect(asks.at(0)?.brief).toContain("<!-- slot:intent -->");
  });

  it("names the intent and scope sections in the one brief refine all gives the agent, and answers the run it started", async () => {
    const { deps, asks } = scene(NO_RUN);
    const verbs = floorPlanVerbs(deps, async () => ({
      planMarkdown: MARKDOWN,
    }));

    const runId = await verbs.refineAll(DRAFT, {
      actor: "ana",
      sections: [REFINE, { ...REFINE, slot: "scope", title: "Scope" }],
    });

    expect({ runId, brief: asks.at(0)?.brief }).toEqual({
      runId: "run-new",
      brief: expect.stringMatching(
        /slot:intent -->\), "Scope" \(<!-- slot:scope -->\)/,
      ),
    });
  });

  it("lists the plan's unresolved finding in the brief a Refine gives the agent, and in a draft's", async () => {
    const snapshot = async () => ({
      planMarkdown: MARKDOWN,
      openFindings: [
        {
          findingId: "f-ground-9k2",
          slot: "scope",
          severity: "warning",
          text: "This section names `ToolResponse`.",
          why: "It is not on the default branch.",
        },
      ],
    });
    const refined = scene({ visits: ON_AUTHOR });
    const drafted = scene({ visits: ON_AUTHOR });

    await floorPlanVerbs(refined.deps, snapshot).refine(DRAFT, REFINE);
    await floorPlanVerbs(drafted.deps, snapshot).draft(DRAFT, {
      known: "checkout drops carts",
      createdBy: "gedaiu",
    });

    expect([
      refined.asks.at(0)?.brief,
      startedDescription(drafted.requests),
    ]).toEqual([
      expect.stringContaining("- Finding f-ground-9k2 on `scope` (warning):"),
      expect.stringContaining("- Finding f-ground-9k2 on `scope` (warning):"),
    ]);
  });

  it("tells the agent what the plan's author already knows on a first draft", async () => {
    const { deps, requests } = scene({ visits: ON_AUTHOR });
    const verbs = floorPlanVerbs(deps, async () => ({
      planMarkdown: MARKDOWN,
    }));

    await verbs.draft(DRAFT, {
      known: "checkout drops carts",
      createdBy: "gedaiu",
    });

    expect(startedDescription(requests)).toContain("checkout drops carts");
  });
});

describe("decideFloorApproval", () => {
  it("refuses while the run is on write", async () => {
    const { deps } = scene({ visits: WHILE_WRITING });

    expect(await decideFloorApproval(deps, APPROVED)).toEqual({
      kind: "refused",
      reason: PLANNING_RUN_OPEN,
    });
  });

  it("hands over a run waiting on its author, asking the floor nothing to write", async () => {
    const { deps, requests } = scene({ visits: ON_AUTHOR });

    expect(await decideFloorApproval(deps, DRAFT)).toEqual({
      kind: "hand-over",
    });
    expect(posts(requests)).toEqual([]);
  });
});

describe("startFloorSpecWork", () => {
  it("starts a fresh run entered at analyse-specs for an approved plan whose run finished", async () => {
    const { deps, requests } = scene({ runs: [FINISHED] });

    const runId = await startFloorSpecWork(deps, {
      plan: APPROVED,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(runId).toBe("run-new");
    expect(posts(requests).at(-1)).toEqual(
      started("analyse-specs", "plan-approve"),
    );
  });

  it("briefs the pass as an amendment to the specs on main when an earlier spec PR merged", async () => {
    const merged = [
      planVisit("open-spec-pr", {
        outcome: "success",
        produced: { pr_url: "https://github.com/re-cinq/lore/pull/7" },
      }),
      planVisit("merged", { outcome: "success" }),
    ];
    const { deps, requests } = scene({
      runs: [FINISHED],
      visits: merged,
      specPrState: "merged",
    });

    await startFloorSpecWork(deps, {
      plan: APPROVED,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(startedDescription(requests)).toContain("spec PR #7");
  });

  it("briefs the pass as amending the branch of a spec PR still open", async () => {
    const open = [
      planVisit("open-spec-pr", {
        outcome: "success",
        produced: { pr_url: "https://github.com/re-cinq/lore/pull/9" },
      }),
    ];
    const { deps, requests } = scene({
      runs: [FINISHED],
      visits: open,
      specPrState: "open",
    });

    await startFloorSpecWork(deps, {
      plan: APPROVED,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(startedDescription(requests)).toContain("Spec PR #9 is open");
  });

  it("keeps the approved brief when the earlier spec PR #7 was closed unmerged, there being nothing to amend", async () => {
    const closed = [
      planVisit("open-spec-pr", {
        outcome: "success",
        produced: { pr_url: "https://github.com/re-cinq/lore/pull/7" },
      }),
    ];
    const { deps, requests } = scene({
      runs: [FINISHED],
      visits: closed,
      specPrState: "closed",
    });

    await startFloorSpecWork(deps, {
      plan: APPROVED,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });
    const description = startedDescription(requests);

    expect({
      approved: description.includes(BRIEF),
      amending: description.includes("PR #7"),
    }).toEqual({ approved: true, amending: false });
  });

  it("refuses with 409 while the run is on write", async () => {
    const { deps } = scene({ visits: WHILE_WRITING });

    await expect(
      startFloorSpecWork(deps, {
        plan: APPROVED,
        planMarkdown: MARKDOWN,
        brief: BRIEF,
      }),
    ).rejects.toMatchObject({
      output: { statusCode: 409 },
      message: PLANNING_RUN_OPEN,
    });
  });

  it("refuses with 409 the plan is not approved for a draft plan", async () => {
    const { deps } = scene(NO_RUN);

    await expect(
      startFloorSpecWork(deps, {
        plan: DRAFT,
        planMarkdown: MARKDOWN,
        brief: BRIEF,
      }),
    ).rejects.toMatchObject({
      output: { statusCode: 409 },
      message: "the plan is not approved",
    });
  });
});

describe("reopenFloorPlan", () => {
  it("reports changes_requested on the merged visit, in gedaiu's name, when the run waits on its spec PR", async () => {
    const { deps, requests } = scene({ visits: ON_MERGED });

    await reopenFloorPlan(deps, APPROVED, "gedaiu");

    expect(posts(requests)).toEqual([
      reported("visit-merged", { outcome: "changes_requested" }, "gedaiu"),
    ]);
  });

  it("reports nothing when the run already waits on its author", async () => {
    const { deps, requests } = scene({ visits: ON_AUTHOR });

    await reopenFloorPlan(deps, APPROVED);

    expect(posts(requests)).toEqual([]);
  });

  it("cancels the run while the specs are being written, and while the spec-tasks are being filed", async () => {
    const cancels = async (visits: VisitView[]) => {
      const { deps, requests } = scene({ visits });

      await reopenFloorPlan(deps, APPROVED);

      return posts(requests).map((request) => request.path);
    };

    expect([await cancels(WHILE_WRITING), await cancels(DECOMPOSING)]).toEqual([
      ["/assembly-runs/run-open/cancel"],
      ["/assembly-runs/run-open/cancel"],
    ]);
  });

  it("gives the floor the reopening as the reason it cancelled the run", async () => {
    const { deps, requests } = scene({ visits: WHILE_WRITING });

    await reopenFloorPlan(deps, APPROVED);

    expect(posts(requests).at(0)?.body).toEqual({
      reason: "the plan was reopened for writing",
    });
  });
});

describe("validateFloorPlan", () => {
  it("starts plan-validate for the draft plan, carrying no markdown since the validator reads the plan live", async () => {
    const { deps, requests } = scene(NO_RUN);

    const runId = await validateFloorPlan(deps, {
      plan: DRAFT,
      actor: "gedaiu",
    });

    expect({
      runId,
      start: posts(requests).map((post) => post.path),
      planMd: startedItem(requests, "plan_md"),
    }).toEqual({
      runId: "run-new",
      start: ["/assembly-lines/plan-validate/start"],
      planMd: undefined,
    });
  });

  it("refuses with 409 while a planning run of the plan is open", async () => {
    const { deps, requests } = scene({ visits: WHILE_ANALYZING });

    await expect(
      validateFloorPlan(deps, { plan: DRAFT, actor: "gedaiu" }),
    ).rejects.toMatchObject({
      output: { statusCode: 409 },
      message: PLANNING_RUN_OPEN,
    });
    expect(posts(requests)).toEqual([]);
  });

  it("refuses with 409 an approved plan", async () => {
    const { deps } = scene(NO_RUN);

    await expect(
      validateFloorPlan(deps, { plan: APPROVED, actor: "gedaiu" }),
    ).rejects.toMatchObject({ output: { statusCode: 409 } });
  });
});

describe("sketchFloorPlan", () => {
  const ASK = { plan: DRAFT, planMarkdown: MARKDOWN, brief: BRIEF };

  it("cancels a legacy run waiting on author and starts plan-prototype at sketch", async () => {
    const { deps, requests } = scene({ visits: ON_AUTHOR });

    await sketchFloorPlan(deps, { ...ASK, actor: "gedaiu" });

    expect(posts(requests)).toEqual([
      REDRAWN_CANCEL,
      expect.objectContaining({ path: "/blobs" }),
      started("sketch", "plan-prototype"),
    ]);
  });

  it("starts a run at sketch for a plan with no run", async () => {
    const { deps, requests } = scene(NO_RUN);

    const runId = await sketchFloorPlan(deps, { ...ASK, actor: "gedaiu" });

    expect({ runId, start: posts(requests).at(-1) }).toEqual({
      runId: "run-new",
      start: started("sketch", "plan-prototype"),
    });
  });

  it("refuses to sketch an approved plan", async () => {
    const { deps, requests } = scene({ visits: ON_AUTHOR });

    await expect(
      sketchFloorPlan(deps, { ...ASK, plan: APPROVED, actor: "gedaiu" }),
    ).rejects.toMatchObject({ output: { statusCode: 409 } });
    expect(posts(requests)).toEqual([]);
  });

  it("refuses to sketch while the sketch agent still draws plan p1", async () => {
    const { deps } = scene({
      visits: [planVisit("author", SUCCESS), planVisit("sketch", null)],
    });

    await expect(
      sketchFloorPlan(deps, { ...ASK, actor: "gedaiu" }),
    ).rejects.toMatchObject({
      output: { statusCode: 409 },
      message: PLANNING_RUN_OPEN,
    });
  });
});

describe("reworkFloorSpec", () => {
  it("posts node.rework.start naming run-open and gedaiu when spec PR 12 has an unresolved review", async () => {
    const { deps, requests } = scene({ visits: ON_MERGED });

    const runId = await reworkFloorSpec(deps, {
      plan: APPROVED,
      actor: "gedaiu",
    });

    expect(runId).toBe("run-open");
    expect(posts(requests)).toEqual([
      {
        method: "POST",
        path: "/events",
        body: {
          name: "node.rework.start",
          payload: { runId: "run-open", requestedBy: "gedaiu" },
        },
      },
    ]);
  });

  it("refuses with 409 when nothing on the spec PR is waiting for the writer", async () => {
    const { deps, requests } = scene({ visits: ON_MERGED, pulls: SILENT });

    await expect(
      reworkFloorSpec(deps, { plan: APPROVED, actor: "gedaiu" }),
    ).rejects.toMatchObject({ output: { statusCode: 409 } });
    expect(posts(requests)).toEqual([]);
  });

  it("refuses with 409 the spec PR is not waiting for review while the run waits on its author", async () => {
    const { deps } = scene({ visits: ON_AUTHOR });

    await expect(
      reworkFloorSpec(deps, { plan: APPROVED, actor: "gedaiu" }),
    ).rejects.toMatchObject({
      output: { statusCode: 409 },
      message: "the spec PR is not waiting for review",
    });
  });
});

describe("floorPlanVerbs", () => {
  it("hands the markdown read for plan p1 to the run it starts as the plan.md blob", async () => {
    const { deps, requests } = scene(NO_RUN);
    const reads: string[] = [];
    const verbs = floorPlanVerbs(deps, async (subject) => {
      reads.push(subject.id);

      return { planMarkdown: MARKDOWN };
    });

    await verbs.draft(DRAFT, {
      known: "Checkout is slow.",
      createdBy: "gedaiu",
    });

    expect(reads).toEqual(["p1"]);
    expect(posts(requests)[0]).toMatchObject({
      path: "/blobs",
      body: MARKDOWN,
    });
  });

  it("hands an approval the snapshot's citable blocks as plan_blocks", async () => {
    const { deps, requests } = scene({ visits: ON_AUTHOR });
    const verbs = floorPlanVerbs(deps, async () => ({
      planMarkdown: MARKDOWN,
      citablePlan: CITABLE,
    }));

    await verbs.handOverApproved(APPROVED, "gedaiu");

    expect(startedItem(requests, "plan_blocks")).toEqual({
      kind: "file",
      ref: PLAN_BLOB_HASH,
      by: "lore",
    });
  });

  it("reopens an approved plan whose run waits on its author and says it did", async () => {
    const { deps } = scene({ visits: ON_AUTHOR });
    const reopened: string[] = [];
    const verbs = floorPlanVerbs(deps, async () => ({
      planMarkdown: MARKDOWN,
    }));

    const locked = await verbs.openForAuthor(APPROVED, async (planId) =>
      reopened.push(planId),
    );

    expect(locked).toBe(true);
    expect(reopened).toEqual(["p1"]);
  });

  it("reopens an approved plan whose run has an open plan-handback visit", async () => {
    const { deps } = scene({
      visits: [
        planVisit("plan-approve", SUCCESS),
        planVisit("plan-handback", null),
      ],
    });
    const reopened: string[] = [];
    const verbs = floorPlanVerbs(deps, async () => ({
      planMarkdown: MARKDOWN,
    }));

    const locked = await verbs.openForAuthor(APPROVED, async (planId) =>
      reopened.push(planId),
    );

    expect({ locked, reopened }).toEqual({ locked: true, reopened: ["p1"] });
  });
});

function startedStoryIssue(requests: FloorRequest[]): string | undefined {
  const body = posts(requests).at(-1)?.body as {
    startItems?: { story_issue?: { ref?: string } };
  };

  return body?.startItems?.story_issue?.ref;
}

const STORIED_RUN = planRun({
  outcome: "failed",
  finishedAt: "2026-10-01T10:00:00.000Z",
  startItems: {
    ...FINISHED.startItems,
    story_issue: { kind: "value", ref: "42", by: "lore" },
  },
});

describe("the user story a planning run carries", () => {
  it("starts the run with story_issue 12 when story 12 was saved on the plan", async () => {
    const { deps, requests } = scene({
      runs: [FINISHED],
      savedStory: { issueNumber: 12 },
    });

    await startFloorDrafting(deps, {
      plan: DRAFT,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(startedStoryIssue(requests)).toBe("12");
  });

  it("starts the run with story_issue 12 rather than the finished run's 42 when story 12 was saved", async () => {
    const { deps, requests } = scene({
      runs: [STORIED_RUN],
      savedStory: { issueNumber: 12 },
    });

    await startFloorDrafting(deps, {
      plan: DRAFT,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(startedStoryIssue(requests)).toBe("12");
  });

  it("starts the run with no story_issue when the saved story was removed though the finished run carries 42", async () => {
    const { deps, requests } = scene({
      runs: [STORIED_RUN],
      savedStory: { issueNumber: null },
    });

    await startFloorDrafting(deps, {
      plan: DRAFT,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(startedStoryIssue(requests)).toBeUndefined();
  });

  it("carries story_issue 42 over from the finished run when nothing was saved on the plan", async () => {
    const { deps, requests } = scene({ runs: [STORIED_RUN] });

    await startFloorDrafting(deps, {
      plan: DRAFT,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(startedStoryIssue(requests)).toBe("42");
  });

  it("starts the run with no story_issue when neither the draft nor an earlier run names a story", async () => {
    const { deps, requests } = scene({ runs: [FINISHED] });

    await startFloorDrafting(deps, {
      plan: DRAFT,
      planMarkdown: MARKDOWN,
      brief: BRIEF,
    });

    expect(startedStoryIssue(requests)).toBeUndefined();
  });
});
