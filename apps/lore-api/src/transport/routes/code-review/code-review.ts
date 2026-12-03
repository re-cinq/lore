// GET /api/repos/{owner}/{repo}/code-review — the code-review loop as the Loops tab shows it (specs/auto-review-loop FR-L1): the pull requests under review, the other open ones, and the newest settled reviews.
import type { ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import type { SectionLimits } from "@re-cinq/lore-shared/loops/loop-sections.js";
import type { ReviewRow } from "@re-cinq/lore-shared/loops/sections/code-review-sections.js";
import { onboardedProject } from "../repos/github-read.js";
import { loopReadRoute } from "../loops/loop-read-route.js";
import { loopPullReads, type LoopPullReads } from "../loops/loop-pull-reads.js";
import { loopRunsOf, type FloorRunPageOf } from "../floor/floor-runs.js";
import { loopRowFields, loopSectionsSchema } from "../loops/loop-sections.js";

const ReviewRowSchema = z.object({
  pr_number: z.number().nullable(),
  pr_url: z.string().nullable(),
  /** The code-review gate skips a draft, so the page says why it is unreviewed. */
  draft: z.boolean(),
  /** review | re-check | reply, null for a pull request no run touched. */
  line: z.string().nullable(),
  /** `state`: the run's status while it is open, its outcome once settled, `unreviewed` for a pull request without a run. */
  ...loopRowFields,
}) satisfies z.ZodType<ReviewRow>;

/** Code review in the shared loop sections: Current, a review run is on it; Backlog, no review has looked at it (a draft waits here until it is ready); Parked, its newest review did not pass (changes requested, or the run failed); Awaiting merge, its newest review passed; Recently addressed, the newest settled runs, whatever became of their pull requests. */
export const CodeReviewSchema = loopSectionsSchema(ReviewRowSchema);

export function codeReviewRoute(
  pageOf: FloorRunPageOf,
  reads: LoopPullReads = loopPullReads(),
): ServerRoute {
  return loopReadRoute({
    segment: "code-review",
    schema: CodeReviewSchema,
    name: "CodeReview",
    description:
      "The code-review loop: pull requests under review, the other open ones, and the newest settled reviews",
    read: (fullName, limits) =>
      readSections({ pageOf, reads }, fullName, limits),
  });
}

async function readSections(
  { pageOf, reads }: { pageOf: FloorRunPageOf; reads: LoopPullReads },
  fullName: string,
  limits: SectionLimits,
) {
  const project = await onboardedProject(fullName);

  return project.loops.sections(
    "review",
    {
      runs: loopRunsOf(pageOf, fullName),
      openPulls: () => reads.openPulls(fullName, project.pulls),
    },
    { limits },
  );
}
