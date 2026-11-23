import { z } from "zod";

/** What one kind of a coverage backfill did: the files it mirrored, the files the ledger already held and it left alone, and Utopia's counts for the items it pushed. */
export const CoverageBackfillCountsSchema = z.object({
  files: z.number(),
  skipped: z.number(),
  created: z.number(),
  updated: z.number(),
  unchanged: z.number(),
});

/** What one repo's code and test backfill answers (specs/utopia-graph-mirror FR7.13). */
export const UtopiaCoverageBackfillSummarySchema = z.object({
  /** The default branch's head the source files were read at. */
  commit: z.string(),
  /** The commit of the test report the tests came from, null when CI has sent the branch none. */
  report_commit: z.string().nullable(),
  code: CoverageBackfillCountsSchema,
  tests: CoverageBackfillCountsSchema,
  /** `<path>: <message>` for every source file and `<item id>: <message>` for every test item that did not land; the others still did. */
  failed: z.array(z.string()),
});

export type CoverageBackfillCounts = z.infer<
  typeof CoverageBackfillCountsSchema
>;
export type UtopiaCoverageBackfillSummary = z.infer<
  typeof UtopiaCoverageBackfillSummarySchema
>;
