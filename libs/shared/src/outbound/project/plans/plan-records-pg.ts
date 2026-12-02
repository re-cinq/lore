import { z } from "zod";
import type { Approval, PlanMeta } from "@re-cinq/planning-document";
import { fromRow, selectList, type DbRow } from "../../../lib/row.js";
import {
  PLAN_COLUMNS,
  PLAN_TABLE,
  type Plan,
} from "../../../domain/models/plan.js";
import type { PgPool } from "../../memory-store.js";
import type { PlanRecords } from "./plan-records-port.js";

/** The columns a plan's meta is read from, for a statement that returns a plan. */
export const PLAN_SELECT = selectList(PLAN_COLUMNS);

const SELECT_PLAN = `SELECT ${PLAN_SELECT} FROM ${PLAN_TABLE} WHERE id = $1`;
const SELECT_REPO_PLANS = `SELECT ${PLAN_SELECT} FROM ${PLAN_TABLE}
  WHERE repo = $1 ORDER BY updated_at DESC`;
// ON DELETE CASCADE takes the plan's state, versions and collab tokens with it.
const DELETE_PLAN = `DELETE FROM ${PLAN_TABLE} WHERE id = $1`;

const PLAN_ID = z.uuid();

/** Plan ids are uuids: any other id names no plan, and is never handed to Postgres, whose uuid cast would fail the statement. */
export function isPlanId(planId: string): boolean {
  return PLAN_ID.safeParse(planId).success;
}

export class PgPlanRecords implements PlanRecords {
  constructor(private readonly pool: PgPool) {}

  async list(repo: string): Promise<PlanMeta[]> {
    const { rows } = await this.pool.query<DbRow>(SELECT_REPO_PLANS, [repo]);

    return rows.map(planMetaOf);
  }

  async get(planId: string): Promise<PlanMeta | null> {
    const row = isPlanId(planId)
      ? (await this.pool.query<DbRow>(SELECT_PLAN, [planId])).rows.at(0)
      : undefined;

    return row ? planMetaOf(row) : null;
  }

  async delete(planId: string): Promise<void> {
    if (!isPlanId(planId)) {
      return;
    }
    await this.pool.query(DELETE_PLAN, [planId]);
  }
}

/** A `lore.plans` row as the planning library's meta. */
export function planMetaOf(row: DbRow): PlanMeta {
  const plan = fromRow<Plan>(PLAN_COLUMNS, row);

  return {
    schemaVersion: 1,
    id: plan.id,
    repo: plan.repo,
    type: plan.type as PlanMeta["type"],
    templateVersion: plan.templateVersion,
    title: plan.title,
    status: plan.status as PlanMeta["status"],
    approval: plan.approval as Approval | null,
    version: plan.currentVersion,
    createdBy: plan.createdBy,
    updatedAt: plan.updatedAt.toISOString(),
  };
}
