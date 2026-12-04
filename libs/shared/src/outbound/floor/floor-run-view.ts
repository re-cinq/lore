import { z } from "zod";
import type { StartedRun } from "@re-cinq/floor-client";

/** One item of a run's bag as the floor carries it: what kind it is, where it lives, who put it there, and a git item's commit. */
export const FloorItemSchema = z.object({
  kind: z.enum(["value", "file", "git"]),
  ref: z.string(),
  by: z.string(),
  sha: z.string().optional(),
});

/** A floor run as the floor's API answers it (`RunView` of @re-cinq/floor-contracts), so a route relaying one publishes its fields rather than an open object. Typed as the floor's own type, so the build fails when the two part ways. */
export const FloorRunViewSchema: z.ZodType<StartedRun["run"]> = z.object({
  id: z.string(),
  lineId: z.string(),
  lineHash: z.string(),
  repo: z.string().nullable(),
  subjectKey: z.string().nullable(),
  startItems: z.record(z.string(), FloorItemSchema),
  outcome: z.string().nullable(),
  reason: z.string().nullable(),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
});
