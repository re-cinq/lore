// The assembled block's sections and debug trace as zod schemas, so `POST /api/context` publishes their fields (specs/lore-sdk FR-005). Each is typed as the interface the assembly builds, so the two cannot part ways.

import { z } from "zod";
import type { AssembledResult } from "./context-assembly-pipeline.js";
import type { AssemblyTrace } from "./context-assembly-trace.js";
import type { SourceItem } from "./context-assembly-format.js";
import type { TraceSection } from "./context-assembly-types.js";

export const AssembledSectionSchema: z.ZodType<
  AssembledResult["sections"][number]
> = z.object({
  header: z.string(),
  tokens: z.number(),
  truncated: z.boolean(),
});

const SourceItemSchema: z.ZodType<SourceItem> = z.object({
  text: z.string(),
  tokens: z.number(),
  source_path: z.string().optional(),
  content_type: z.string().optional(),
  repo: z.string().optional(),
  score: z.number().optional(),
  similarity: z.number().optional(),
  ingested_at: z.string().optional(),
  content_hash: z.string().optional(),
});

const TraceSectionSchema: z.ZodType<TraceSection> = z.object({
  header: z.string(),
  source: z.string(),
  priority: z.number(),
  status: z.enum(["ok", "empty", "error", "no-match", "disabled", "timeout"]),
  allocatedBudget: z.number(),
  rawTokens: z.number(),
  finalTokens: z.number(),
  truncated: z.boolean(),
  included: z.boolean(),
  omitReason: z.string().optional(),
  vectorLegRows: z.number().optional(),
  items: z.array(SourceItemSchema),
});

export const AssemblyTraceSchema: z.ZodType<AssemblyTrace> = z.object({
  query: z.string(),
  template: z.string(),
  effectiveBudget: z.number(),
  crossRepo: z.boolean(),
  templateSections: z.array(
    z.object({
      header: z.string(),
      source: z.string(),
      priority: z.number(),
      max_tokens: z.number().optional(),
    }),
  ),
  sections: z.array(TraceSectionSchema),
  budget: z.object({
    total: z.number(),
    used: z.number(),
    leftover: z.number(),
  }),
  freshness: z.object({ state: z.string(), message: z.string() }),
  embedderDegraded: z.boolean(),
  timingsMs: z.object({
    total: z.number(),
    perSource: z.record(z.string(), z.number()),
  }),
});
