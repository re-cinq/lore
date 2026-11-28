import { z } from "zod";
import type { ColumnMap } from "../../lib/row.js";

/** `lore.spec_tickets_skips` — a merged pull request that started no spec-tickets run, with why, read by the Loops tab and the plan page. */
export const SpecTicketsSkipSchema = z.object({
  repo: z.string(),
  prNumber: z.number(),
  prUrl: z.string().nullable(),
  title: z.string(),
  reason: z.string(),
  detail: z.string(),
  createdAt: z.string(),
});

export type SpecTicketsSkipRow = z.infer<typeof SpecTicketsSkipSchema>;

export const SPEC_TICKETS_SKIP_COLUMNS = {
  repo: "repo",
  prNumber: "pr_number",
  prUrl: "pr_url",
  title: "title",
  reason: "reason",
  detail: "detail",
  createdAt: "created_at",
} as const satisfies ColumnMap<SpecTicketsSkipRow>;

export const SPEC_TICKETS_SKIP_TABLE = "lore.spec_tickets_skips";
