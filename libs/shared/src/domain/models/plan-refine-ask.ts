import { z } from "zod";
import type { ColumnMap } from "../../lib/row.js";

/** `lore.plan_refine_asks` — the section a person asked the planning agent to refine, at most one per plan, naming one section or several. A node started by hand carries no items, so the ask is read from here rather than from the run's bag. */

export const PLAN_REFINE_ASK_TABLE = "lore.plan_refine_asks";

export const PlanRefineAskSectionSchema = z.object({
  slot: z.string(),
  title: z.string(),
  baseHash: z.string(),
  inputs: z.unknown(),
  uses: z.unknown(),
});

export const PlanRefineAskSchema = z.object({
  planId: z.string(),
  /** The first section of `sections`, kept for pods of the previous version that read these columns. */
  slot: z.string().nullable(),
  title: z.string().nullable(),
  baseHash: z.string().nullable(),
  inputs: z.unknown(),
  uses: z.unknown(),
  /** Every section the ask names, each with its hash when the ask was made, so a pass reports on what its person read. Null on a row a previous version wrote. */
  sections: z.array(PlanRefineAskSectionSchema).nullable(),
  /** What the agent is told to do, as the brief words it. */
  brief: z.string(),
  askedAt: z.date(),
});

export type PlanRefineAsk = z.infer<typeof PlanRefineAskSchema>;

export const PLAN_REFINE_ASK_COLUMNS = {
  planId: "plan_id",
  slot: "slot",
  title: "title",
  baseHash: "base_hash",
  inputs: "inputs",
  uses: "uses",
  sections: "sections",
  brief: "brief",
  askedAt: "asked_at",
} as const satisfies ColumnMap<PlanRefineAsk>;
