// A repository's plans: the records `lore.plans` holds, each plan's planning run on the floor, and the verbs that move a plan along its planning line.
import type { PlanMeta } from "@re-cinq/planning-document";
import type { PullRequests } from "../pulls/pull-requests.js";
import { repoPlanVerbs, type SnapshotOf } from "./floor-plan-verbs.js";
import type { FloorPlanDeps, PlanFloor } from "./floor-plan-line.js";
import type { PlanVerbs } from "./plan-engine.js";
import { floorPlanLineState, type FloorPlanLine } from "./floor-plan-runs.js";
import type { PlanRecords } from "./plan-records-port.js";
import type { PlanStories } from "./plan-stories.js";
import type { RefineAsks } from "./refine-asks.js";
import { ensureSpecBranch, type SpecBranchRepo } from "./spec-branch.js";
import type { SpecReviewReads } from "./spec-rework.js";

/** GitHub as whoever acts for the plan, reached only when a verb needs it, so a verb that asks GitHub nothing needs no token. */
export type PlanGitHub = () => Promise<{
  repo: SpecBranchRepo;
  pulls: SpecReviewReads & Pick<PullRequests, "get">;
}>;

export interface PlansDeps {
  records: PlanRecords;
  /** The repository's runs on the floor and the floor beneath them a planning line reads and writes. */
  floor: PlanFloor;
  refineAsks: Pick<RefineAsks, "record">;
  stories: Pick<PlanStories, "saved">;
}

/** What a verb needs from whoever calls it. */
export interface PlanVerbsHandIn {
  /** The live plan, read where its collab document is held. */
  snapshotOf: SnapshotOf;
  /** The GitHub numeric id of the person whose request starts a run; absent where no person is behind it. */
  startedBy?: number;
  /** GitHub as whoever acts for the plan: the person who asked, or the App. */
  github: PlanGitHub;
}

export class Plans {
  constructor(
    private readonly fullName: string,
    private readonly deps: PlansDeps,
  ) {}

  /** The repository's plans, most recently changed first. */
  list(): Promise<PlanMeta[]> {
    return this.deps.records.list(this.fullName);
  }

  /** Null for a plan of another repository, as for one Lore does not have: one repository's view never reads another's. */
  async get(planId: string): Promise<PlanMeta | null> {
    const plan = await this.deps.records.get(planId);

    return plan?.repo === this.fullName ? plan : null;
  }

  /** Removes the plan for good, with its document, versions and collab tokens, and answers the plan it removed; a plan of another repository is kept, as one Lore does not have, and answers null. */
  async delete(planId: string): Promise<PlanMeta | null> {
    const plan = await this.get(planId);

    if (plan) {
      await this.deps.records.delete(planId);
    }

    return plan;
  }

  /** The plan's planning run, open if there is one and otherwise the newest; null before any started, and for a plan of another repository. */
  currentRun(planId: string): Promise<FloorPlanLine | null> {
    return floorPlanLineState(this.deps.floor, {
      repo: this.fullName,
      planId,
    });
  }

  /** The verbs of the repository's planning line (draft, refine, approve, reopen, spec work), each refusing a plan of another repository. */
  verbs({ snapshotOf, startedBy, github }: PlanVerbsHandIn): PlanVerbs {
    return repoPlanVerbs(
      this.fullName,
      { ...planLineDeps(this.deps, github), startedBy },
      snapshotOf,
    );
  }
}

function planLineDeps(
  { floor, refineAsks, stories }: PlansDeps,
  github: PlanGitHub,
): FloorPlanDeps {
  const pulls = async () => (await github()).pulls;

  return {
    floor,
    specBranch: async (plan) => ensureSpecBranch((await github()).repo, plan),
    baseBranch: async () => (await github()).repo.defaultBranch(),
    specPrState: async (_repo, prNumber) =>
      (await (await pulls()).get(prNumber))?.state ?? null,
    pulls: {
      listReviewThreads: async (pr) => (await pulls()).listReviewThreads(pr),
      listComments: async (pr) => (await pulls()).listComments(pr),
      listReviews: async (pr) => (await pulls()).listReviews(pr),
    },
    recordRefineAsk: (ask) => refineAsks.record(ask),
    savedStory: (planId) => stories.saved(planId),
  };
}
