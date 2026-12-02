// A repository's plans: the records `lore.plans` holds and each plan's planning run on the floor.
import type { PlanMeta } from "@re-cinq/planning-document";
import type { FloorRuns } from "../runs/runs.js";
import type { RunsPort } from "../runs/runs-port.js";
import { floorPlanLineState, type FloorPlanLine } from "./floor-plan-runs.js";
import type { PlanRecords } from "./plan-records-port.js";

export interface PlansDeps {
  records: PlanRecords;
  runs: Pick<FloorRuns, "page">;
  /** The visits of a run the repository's own page answered, read without asking again whose run it is. */
  stationRuns: RunsPort["stationRuns"];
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
    const { runs, stationRuns } = this.deps;

    return floorPlanLineState(
      { runsOf: async () => runs, stationRuns },
      { repo: this.fullName, planId },
    );
  }
}
