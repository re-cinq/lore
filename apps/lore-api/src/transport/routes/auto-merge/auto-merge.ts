// GET /api/repos/{owner}/{repo}/auto-merge — the auto-merge loop as the Loops tab shows it (specs/protected-branch-merge): every pull request it works or will work, in the shared loop sections.
import type { Pool } from "pg";
import type { ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import type { Project } from "@re-cinq/lore-shared";
import type { MergeReads } from "@re-cinq/lore-shared/project/loops/auto-merge-read.js";
import type { SectionLimits } from "@re-cinq/lore-shared/loops/loop-sections.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import type {
  MergeBlock,
  MergeRow,
} from "@re-cinq/lore-shared/loops/sections/auto-merge-sections.js";
import { loopRunsOf, type FloorRunPageOf } from "../floor/floor-runs.js";
import { DB_UNAVAILABLE } from "../common-schemas.js";
import { onboardedProject } from "../repos/github-read.js";
import { loopPullReads, type LoopPullReads } from "../loops/loop-pull-reads.js";
import { loopReadRoute } from "../loops/loop-read-route.js";
import { loopRowFields, loopSectionsSchema } from "../loops/loop-sections.js";

const MergeRowSchema = z.object({
  pr_number: z.number(),
  pr_url: z.string().nullable(),
  /** `state`: `reviewed` (waiting for the loop), the run's status while it works, `armed` (approved, GitHub merging), `waiting` (only its minimum age is left), `blocked` (a person must act), or `merged`. */
  ...loopRowFields,
  /** What holds the pull request, in words: when it may merge, a stored blocked reason, or why the loop left it. */
  blocked: z.string().nullable(),
}) satisfies z.ZodType<MergeRow>;

/** Auto merge in the shared loop sections: Current, a run is working it; Backlog, code review passed and no run yet; Parked, the run left it for a person or a blocked reason waits on one; Awaiting merge, approved and armed, or only its minimum age is left; Recently addressed, pull requests the loop worked that merged this week. */
export const AutoMergeSchema = loopSectionsSchema(MergeRowSchema);

const BLOCKS_SQL = `SELECT pr_number, reason, detail
       FROM pipeline.pr_blocked_reasons
      WHERE repo = $1 AND closed_at IS NULL`;

export function autoMergeRoute(
  getPool: () => Pool | null,
  pageOf: FloorRunPageOf,
  reads: LoopPullReads = loopPullReads(),
): ServerRoute {
  return loopReadRoute({
    segment: "auto-merge",
    schema: AutoMergeSchema,
    name: "AutoMerge",
    description:
      "The auto-merge loop: every open pull request code review passed, by the loop's run on it and what blocks it, and the ones it worked that merged this week",
    read: (fullName, limits) =>
      readSections({ getPool, pageOf, reads }, fullName, limits),
  });
}

interface MergeSources {
  getPool: () => Pool | null;
  pageOf: FloorRunPageOf;
  reads: LoopPullReads;
}

/** The blocked reasons live in Postgres, so with no database the loop answers 503 before anything is read. */
async function readSections(
  sources: MergeSources,
  fullName: string,
  limits: SectionLimits,
) {
  const pool = sources.getPool();

  enforceTrue(pool, apiError(503), DB_UNAVAILABLE);
  const project = await onboardedProject(fullName);

  return project.loops.sections(
    "merge",
    mergeReads({ ...sources, pool }, project, fullName),
    { limits },
  );
}

/** The loop's reads bound to the repository: its runs, its pull requests through the shared pull reads, and its stored blocked reasons. */
function mergeReads(
  { pool, pageOf, reads }: Omit<MergeSources, "getPool"> & { pool: Pool },
  project: Project,
  fullName: string,
): MergeReads {
  return {
    runs: loopRunsOf(pageOf, fullName),
    openPulls: () => reads.openPulls(fullName, project.pulls),
    mergedThisWeek: () => reads.mergedThisWeek(fullName, project.pulls),
    checksOf: (sha) => reads.checksOf(fullName, sha, project.pulls),
    blocks: () => storedBlocks(pool, fullName),
    settings: () => project.settings.rawSettings(),
  };
}

async function storedBlocks(pool: Pool, repo: string): Promise<MergeBlock[]> {
  const { rows } = await pool.query<{
    pr_number: string | number;
    reason: string;
    detail: string | null;
  }>(BLOCKS_SQL, [repo]);

  return rows.map((row) => ({
    prNumber: Number(row.pr_number),
    reason: row.reason,
    detail: row.detail,
  }));
}
