import { z } from "zod";
import type {
  LoopRowFields,
  SectionLimits,
} from "@re-cinq/lore-shared/loops/loop-sections.js";
import { PipelineNodeSchema } from "../../../work/assembly-line-station/pipeline-node-schema.js";

/** What every loop's row carries besides its own reference: its state, the open run on it with that run's stages, and when it was opened. */
export const loopRowFields = {
  title: z.string(),
  state: z.string(),
  run_id: z.string().nullable(),
  pipeline: z.array(PipelineNodeSchema).nullable(),
  created_at: z.string().nullable(),
} satisfies Record<keyof LoopRowFields, z.ZodTypeAny>;

/** A row named by its own reference and link, with why its run stopped short: spec upkeep's and spec tickets'. */
export const RefRowSchema = z.object({
  ref: z.string(),
  url: z.string().nullable(),
  ...loopRowFields,
  blocked: z.string().nullable(),
});

/** The sections every loop's read answers (specs/implementation-loop FR9), so the Loops tab joins them by name: work a run is on now, work waiting, work parked on a person, work awaiting its merge, and work recently done. */
export function loopSectionsSchema<Row extends z.ZodTypeAny>(row: Row) {
  return z.object({
    current: z.array(row),
    backlog: z.array(row),
    parked: z.array(row),
    awaiting_merge: z.array(row),
    recent: z.array(row),
  });
}

/** The most rows one section may be asked for. */
const MAX_SECTION_LIMIT = 200;

// eslint-disable-next-line re-lint/max-member-chain -- a schema built by chaining, not a reach into collaborators
const sectionLimit = z.coerce
  .number()
  .int()
  .min(1)
  .max(MAX_SECTION_LIMIT)
  .optional();

/** How many rows of each section the page shows, `?recent=5&backlog=10`; a section with none named is answered whole. */
export const SectionLimitsQuery = z.object({
  backlog: sectionLimit,
  parked: sectionLimit,
  awaiting_merge: sectionLimit,
  recent: sectionLimit,
}) satisfies z.ZodType<SectionLimits>;
