// The mini pipeline's dot on the wire: built by the shared `miniPipeline`.
import { z } from "zod";
import type { PipelineNode } from "@re-cinq/lore-shared/loops/loop-sections.js";

/** One node of a run, in graph order — the mini pipeline's dot. */
export const PipelineNodeSchema = z.object({
  node_id: z.string(),
  /** success | failed | changes_requested | stalled | running | waiting | pending */
  state: z.string(),
}) satisfies z.ZodType<PipelineNode>;
