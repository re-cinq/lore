// The floor's runs as the list page reads them: wire rows with their pull request, cost and mini pipeline, and the floor's own cursor.
import { z } from "zod";
import { githubIssueUrl } from "@re-cinq/lore-shared/github-host.js";
import type { AssemblyRunSummary } from "@re-cinq/lore-shared/project/assembly-runs/assembly-runs-port.js";
import {
  RunRowSchema,
  toRunRow,
  type RunEnrichment,
} from "../assembly-runs/run-row.js";
import { FloorItemSchema } from "@re-cinq/lore-shared/floor/floor-run-view.js";
import { PipelineNodeSchema } from "../assembly-line-station/pipeline-node-schema.js";
import type {
  FloorRunListing,
  FloorRunPageQuery,
  FloorRunReader,
} from "./floor-run-reader.js";

export const FloorRunRowSchema = RunRowSchema.extend({
  pipeline: z.array(PipelineNodeSchema),
  startItems: z.record(z.string(), FloorItemSchema).optional(),
});

export type FloorRunRow = z.infer<typeof FloorRunRowSchema>;

export const FloorRunPageSchema = z.object({
  runs: z.array(FloorRunRowSchema),
  next_cursor: z.string().nullable(),
});

export type FloorRunSource = Pick<
  FloorRunReader,
  "page" | "listing" | "costsByRun"
>;

/** What a floor run joins beyond itself: its cost is the floor's sum; its pull request and issue are the task's where the run keeps one (the implementation loop's open-pr station writes the pull request there), else its own start items. */
export function floorEnrichmentOf(
  run: AssemblyRunSummary,
  costUsd: number | undefined,
  task: RunEnrichment = NO_TASK,
): RunEnrichment {
  return {
    pr_url: task.pr_url ?? stringArg(run, "pr_url"),
    task_pr_number: task.task_pr_number,
    ...storyIssueOf(run, task),
    created_by: task.created_by,
    cost_usd: costUsd ?? null,
  };
}

const NO_TASK: RunEnrichment = {
  pr_url: null,
  task_pr_number: null,
  issue_url: null,
  issue_number: null,
  created_by: null,
  cost_usd: null,
};

/** The planning line's user story is a start item; any other issue is the task's. */
function storyIssueOf(
  run: AssemblyRunSummary,
  task: RunEnrichment,
): Pick<RunEnrichment, "issue_url" | "issue_number"> {
  const storyIssue = stringArg(run, "story_issue");

  if (!storyIssue) {
    return { issue_url: task.issue_url, issue_number: task.issue_number };
  }

  return {
    issue_url: githubIssueUrl(run.repo, storyIssue),
    issue_number: Number(storyIssue),
  };
}

function stringArg(run: AssemblyRunSummary, name: string): string | null {
  const value = run.args[name];

  return typeof value === "string" ? value : null;
}

function wireRow(
  listing: FloorRunListing,
  costs: ReadonlyMap<string, number>,
): FloorRunRow {
  const enrichment = floorEnrichmentOf(listing.run, costs.get(listing.run.id));

  return {
    ...toRunRow(listing.run, enrichment),
    pipeline: listing.pipeline,
    startItems: listing.startItems,
  };
}

const NO_COSTS: ReadonlyMap<string, number> = new Map();

export class FloorRunRows {
  constructor(private readonly reader: FloorRunSource) {}

  /** One page as the list page reads it: the wire rows and the floor's cursor. Costs are read as `costsByRunOf` reads them (one read per run up to ten, one `{ since }` read above), and a run whose cost the floor cannot sum is listed without one: the `{ since }` read scans from the oldest run on the page, and on 2026-10-25 it timed out and failed every page with it. */
  async page(
    query: FloorRunPageQuery,
  ): Promise<z.infer<typeof FloorRunPageSchema>> {
    const { runs, nextCursor } = await this.reader.page(query);

    if (runs.length === 0) {
      return { runs: [], next_cursor: nextCursor };
    }
    const costs = await this.reader.costsByRun(runs.map(({ run }) => run));

    return {
      runs: runs.map((listing) => wireRow(listing, costs)),
      next_cursor: nextCursor,
    };
  }

  /** The same page with no cost on any row, for a reader that shows none (the Loops tab): the floor's cost summary takes seconds a page (re-cinq/floor#52) while the list takes a quarter of one. */
  async pageWithoutCost(
    query: FloorRunPageQuery,
  ): Promise<z.infer<typeof FloorRunPageSchema>> {
    const { runs, nextCursor } = await this.reader.page(query);

    return {
      runs: runs.map((listing) => wireRow(listing, NO_COSTS)),
      next_cursor: nextCursor,
    };
  }

  /** One run as a wire row, for a live update; null for a run the floor does not hold. */
  async row(runId: string): Promise<FloorRunRow | null> {
    const listing = await this.reader.listing(runId);

    if (!listing) {
      return null;
    }
    const costs = await this.reader.costsByRun([listing.run]);

    return wireRow(listing, costs);
  }
}
