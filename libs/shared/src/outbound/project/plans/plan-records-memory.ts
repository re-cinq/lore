import type { PlanMeta } from "@re-cinq/planning-document";
import type { PlanRecords } from "./plan-records-port.js";

export class InMemoryPlanRecords implements PlanRecords {
  constructor(readonly plans: PlanMeta[] = []) {}

  async list(repo: string): Promise<PlanMeta[]> {
    return this.plans
      .filter((plan) => plan.repo === repo)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async get(planId: string): Promise<PlanMeta | null> {
    return this.plans.find((plan) => plan.id === planId) ?? null;
  }

  async delete(planId: string): Promise<void> {
    const at = this.plans.findIndex((plan) => plan.id === planId);

    this.plans.splice(at, at < 0 ? 0 : 1);
  }
}
