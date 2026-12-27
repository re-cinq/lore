import { z } from "zod";

/** Whether a tile has a figure: live, not measurable yet, or too few runs behind it. */
export const SCORECARD_STATUSES = [
  "live",
  "not_measured",
  "not_enough_runs",
] as const;

export const ScorecardTileSchema = z.object({
  id: z.string(),
  status: z.enum(SCORECARD_STATUSES),
  value: z.number().nullable().optional(),
  /** How many items the figure was computed from. */
  item_count: z.number().optional(),
  /** Median and P85 lead time, in seconds, on the lead-time tile. */
  median_seconds: z.number().nullable().optional(),
  p85_seconds: z.number().nullable().optional(),
  /** Plain-words reason a tile has no figure. */
  reason: z.string().optional(),
  /** The target given beside the figure, never computed. */
  target: z.string().optional(),
  /** What a gate tile counts, in plain words. */
  definition: z.string().optional(),
});

export type ScorecardTile = z.infer<typeof ScorecardTileSchema>;

/** The Scorecard over its fixed 30-day window. */
export const ScorecardSchema = z.object({
  window_days: z.literal(30),
  tiles: z.array(ScorecardTileSchema),
  items: z.object({ total: z.number(), merged: z.number() }),
});

export type Scorecard = z.infer<typeof ScorecardSchema>;
