import { describe, expect, it } from "vitest";
import type { PlanMeta } from "@re-cinq/planning-document";
import {
  planRun,
  planVisit,
  recordedPlanFloor,
  type PlanFloorScene,
} from "../../floor/recorded-plan-floor.js";
import type { RefineAsk } from "./refine-asks.js";
import { InMemoryPlanRecords } from "./plan-records-memory.js";
import type { PlanFloor } from "./floor-plan-line.js";
import { planFloorOf } from "./plan-floor.js";
import { Plans, type PlanGitHub } from "./plans.js";

const REPO = "re-cinq/lore";

function plan(id: string, repo: string, updatedAt: string): PlanMeta {
  return {
    schemaVersion: 1,
    id,
    repo,
    type: "feature",
    templateVersion: 1,
    title: `Plan ${id}`,
    status: "draft",
    approval: null,
    version: 1,
    createdBy: "gedaiu",
    updatedAt,
  };
}

const P1 = plan("p1", REPO, "2026-12-01T10:00:00.000Z");
const P2 = plan("p2", REPO, "2026-12-02T10:00:00.000Z");
const OTHER = plan("p9", "re-cinq/other", "2026-12-02T11:00:00.000Z");

const ON_MAIN: Awaited<ReturnType<PlanGitHub>> = {
  repo: {
    branchExists: async () => true,
    createBranch: () => Promise.reject(new Error("no branch is cut")),
    defaultBranch: async () => "main",
  },
  pulls: {
    get: () => Promise.reject(new Error("no pull request is read")),
    listReviewThreads: () => Promise.reject(new Error("no thread is read")),
    listComments: () => Promise.reject(new Error("no comment is read")),
    listReviews: () => Promise.reject(new Error("no review is read")),
  },
};

const NO_GITHUB: PlanGitHub = () =>
  Promise.reject(new Error("GitHub was asked"));

const PLAN_MD = async () => ({ planMarkdown: "# Plan p1" });

function subject({ id, repo, title, status }: PlanMeta) {
  return { id, repo, title, status };
}

function scene(
  floorScene: PlanFloorScene = {},
  floorChange: Partial<PlanFloor> = {},
) {
  const records = new InMemoryPlanRecords([P1, P2, OTHER]);
  const { floor, requests } = recordedPlanFloor(floorScene);
  const asked: RefineAsk[] = [];
  const plans = new Plans(REPO, {
    records,
    floor: { ...planFloorOf(floor), ...floorChange },
    refineAsks: {
      record: async (ask) => {
        asked.push(ask);
      },
    },
    stories: { saved: async () => undefined },
  });

  return { records, plans, requests, asked };
}

function startsOf(requests: { method: string; path: string; body: unknown }[]) {
  return requests
    .filter(({ path }) => path.endsWith("/start"))
    .map(({ path, body }) => ({ path, body }));
}

describe("Plans", () => {
  it("lists re-cinq/lore's plans p2 then p1, newest first, and not re-cinq/other's p9", async () => {
    const { plans } = scene();

    expect((await plans.list()).map(({ id }) => id)).toEqual(["p2", "p1"]);
  });

  it("answers re-cinq/lore's plan p1", async () => {
    const { plans } = scene();

    expect(await plans.get("p1")).toEqual(P1);
  });

  it("answers null for p9, a plan of re-cinq/other", async () => {
    const { plans } = scene();

    expect(await plans.get("p9")).toBeNull();
  });

  it("deletes re-cinq/lore's plan p1, answering it, and keeps p2", async () => {
    const { plans, records } = scene();

    expect({
      deleted: await plans.delete("p1"),
      left: records.plans,
    }).toEqual({ deleted: P1, left: [P2, OTHER] });
  });

  it("deletes nothing for p9, a plan of re-cinq/other, answering null, and keeps it", async () => {
    const { plans, records } = scene();

    expect({
      deleted: await plans.delete("p9"),
      left: records.plans,
    }).toEqual({ deleted: null, left: [P1, P2, OTHER] });
  });

  it("answers null to deleting p1 a second time", async () => {
    const { plans } = scene();

    await plans.delete("p1");

    expect(await plans.delete("p1")).toBeNull();
  });

  it("answers p1's open planning run parked on author", async () => {
    const { plans } = scene({
      runs: [planRun()],
      visits: {
        "run-open": [
          planVisit("analyze", { outcome: "success" }),
          planVisit("author", null),
        ],
      },
    });

    expect(await plans.currentRun("p1")).toMatchObject({
      lineId: "run-open",
      status: "open",
      open: "author",
      parkedAuthor: { nodeId: "author", visitId: "visit-author" },
    });
  });

  it("answers null for p1 before any planning run started", async () => {
    const { plans } = scene({ runs: [] });

    expect(await plans.currentRun("p1")).toBeNull();
  });

  it("drafts p1 by starting re-cinq/lore's planning line on lore/feature-planning/p1 from main, answering run-new", async () => {
    const { plans, requests } = scene();
    const run = await plans
      .verbs({ snapshotOf: PLAN_MD, github: async () => ON_MAIN })
      .draft(subject(P1), { known: "", createdBy: "gedaiu" });

    expect({ run, starts: startsOf(requests) }).toMatchObject({
      run: "run-new",
      starts: [
        {
          path: "/assembly-lines/feature-planning/start",
          body: {
            repo: "github.com/re-cinq/lore",
            startItems: {
              repo: { ref: "github.com/re-cinq/lore@lore/feature-planning/p1" },
              base: { ref: "github.com/re-cinq/lore@main" },
              plan_id: { ref: "p1" },
            },
          },
        },
      ],
    });
  });

  it("starts p1's planning line in the name of person 42 when their request drafts it", async () => {
    const { plans, requests } = scene();

    await plans
      .verbs({
        snapshotOf: PLAN_MD,
        startedBy: 42,
        github: async () => ON_MAIN,
      })
      .draft(subject(P1), { known: "", createdBy: "gedaiu" });

    expect(startsOf(requests)).toMatchObject([
      { body: { startItems: { started_by: { ref: "person:42" } } } },
    ]);
  });

  it("reaches GitHub only through the github handed in", async () => {
    const { plans } = scene();

    await expect(
      plans
        .verbs({ snapshotOf: PLAN_MD, github: NO_GITHUB })
        .draft(subject(P1), { known: "", createdBy: "gedaiu" }),
    ).rejects.toThrow(new Error("GitHub was asked"));
  });

  it("decides p1's approval from the floor alone, asking GitHub nothing", async () => {
    const { plans } = scene();

    expect(
      await plans
        .verbs({ snapshotOf: PLAN_MD, github: NO_GITHUB })
        .approvalDecision(subject(P1)),
    ).toEqual({ kind: "start-spec-work" });
  });

  it("refuses to draft p9, a plan of re-cinq/other, with 404 and asks the floor nothing", async () => {
    const { plans, requests } = scene();

    await expect(
      plans
        .verbs({ snapshotOf: PLAN_MD, github: NO_GITHUB })
        .draft(subject(OTHER), { known: "", createdBy: "gedaiu" }),
    ).rejects.toMatchObject({
      output: { statusCode: 404 },
      message: "plan not found",
    });
    expect(requests).toEqual([]);
  });

  it("refuses every verb on p9, a plan of re-cinq/other, with 404", async () => {
    const { plans } = scene();
    const verbs = plans.verbs({
      snapshotOf: PLAN_MD,
      github: async () => ON_MAIN,
    });
    const p9 = subject(OTHER);
    const settled = await Promise.allSettled([
      verbs.draft(p9, { known: "", createdBy: "gedaiu" }),
      verbs.refine(p9, {
        slot: "why",
        title: "Why",
        baseHash: "h",
        inputs: {},
        uses: {},
        actor: "gedaiu",
      }),
      verbs.approvalDecision(p9),
      verbs.handOverApproved(p9, "gedaiu"),
      verbs.reopen(p9, "gedaiu"),
      verbs.openForAuthor(p9, async () => undefined),
      verbs.startSpecWork(p9, "gedaiu"),
      verbs.reworkSpec(p9, "gedaiu"),
      verbs.validate(p9, "gedaiu"),
      verbs.sketch(p9, "gedaiu"),
    ]);

    expect(
      settled.map((result) =>
        result.status === "rejected"
          ? (result.reason as { output?: { statusCode: number } }).output
              ?.statusCode
          : result.status,
      ),
    ).toEqual(Array(10).fill(404));
  });

  it("reopens p1 by cancelling run-open, whose analyze visit is still running, asking GitHub nothing", async () => {
    const { plans, requests } = scene({
      runs: [planRun()],
      visits: { "run-open": [planVisit("analyze", null)] },
    });

    await plans
      .verbs({ snapshotOf: PLAN_MD, github: NO_GITHUB })
      .reopen(subject({ ...P1, status: "approved" }), "gedaiu");

    expect(
      requests
        .filter(({ method }) => method === "POST")
        .map(({ path, body }) => ({ path, body })),
    ).toEqual([
      {
        path: "/assembly-runs/run-open/cancel",
        body: { reason: expect.any(String) },
      },
    ]);
  });

  it("sketches p1 on a fresh run entered at sketch when the floor no longer has the line version its finished run walked", async () => {
    const { plans, requests } = scene(
      {
        runs: [
          planRun({
            outcome: "success",
            finishedAt: "2026-10-01T10:00:00.000Z",
          }),
        ],
        visits: {
          "run-open": [planVisit("analyze", { outcome: "success" })],
        },
      },
      { lines: { version: async () => null } },
    );

    await plans
      .verbs({ snapshotOf: PLAN_MD, github: async () => ON_MAIN })
      .sketch(subject(P1), "gedaiu");

    expect(startsOf(requests)).toMatchObject([
      { body: { entry: "sketch", startItems: { plan_id: { ref: "p1" } } } },
    ]);
  });

  it.each([
    { state: "merged" as const, amending: true },
    { state: null, amending: false },
  ])(
    "briefs p1's spec work as amending spec PR #7 is $amending when GitHub reads the PR as $state",
    async ({ state, amending }) => {
      const { plans, requests } = scene({
        runs: [
          planRun({
            outcome: "success",
            finishedAt: "2026-10-01T10:00:00.000Z",
          }),
        ],
        visits: {
          "run-open": [
            planVisit("open-spec-pr", {
              outcome: "success",
              produced: { pr_url: "https://github.com/re-cinq/lore/pull/7" },
            }),
          ],
        },
      });
      const github: PlanGitHub = async () => ({
        ...ON_MAIN,
        pulls: {
          ...ON_MAIN.pulls,
          get: async () =>
            state && {
              repo: REPO,
              number: 7,
              title: "Specs for p1",
              branch: "lore/feature-planning/p1",
              state,
              labels: [],
              url: "https://github.com/re-cinq/lore/pull/7",
            },
        },
      });

      await plans
        .verbs({ snapshotOf: PLAN_MD, github })
        .startSpecWork(subject({ ...P1, status: "approved" }), "gedaiu");
      const [start] = startsOf(requests);
      const description = (
        start?.body as { startItems: { description: { ref: string } } }
      ).startItems.description.ref;

      expect(description.includes("spec PR #7")).toBe(amending);
    },
  );
});
