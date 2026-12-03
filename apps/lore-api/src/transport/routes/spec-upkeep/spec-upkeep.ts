// GET /api/repos/{owner}/{repo}/spec-upkeep — the spec upkeep loop as the Loops tab shows it: its weekly runs and the pull requests they opened, in the shared loop sections.
import type { ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import type { UpkeepRow } from "@re-cinq/lore-shared/loops/sections/spec-upkeep-sections.js";
import { loopRunsOf, type FloorRunPageOf } from "../floor/floor-runs.js";
import { onboardedProject } from "../repos/github-read.js";
import { loopReadRoute } from "../loops/loop-read-route.js";
import { loopPullReads, type LoopPullReads } from "../loops/loop-pull-reads.js";
import { loopSectionsSchema, RefRowSchema } from "../loops/loop-sections.js";

const UpkeepRowSchema = RefRowSchema satisfies z.ZodType<UpkeepRow>;

/** Spec upkeep in the shared loop sections: Current, a run is working; Backlog, always empty (the loop runs every Monday); Parked, the newest run stopped short of a pull request; Awaiting merge, its open pull request once no run works it; Recently addressed, its pull requests merged this week. */
export const SpecUpkeepSchema = loopSectionsSchema(UpkeepRowSchema);

export function specUpkeepRoute(
  pageOf: FloorRunPageOf,
  reads: LoopPullReads = loopPullReads(),
): ServerRoute {
  return loopReadRoute({
    segment: "spec-upkeep",
    schema: SpecUpkeepSchema,
    name: "SpecUpkeep",
    description:
      "The spec upkeep loop: its weekly runs and the pull requests they opened, in the shared loop sections",
    read: (fullName) => readSections({ pageOf, reads }, fullName),
  });
}

async function readSections(
  { pageOf, reads }: { pageOf: FloorRunPageOf; reads: LoopPullReads },
  fullName: string,
) {
  const project = await onboardedProject(fullName);

  return project.loops.sections("upkeep", {
    runs: loopRunsOf(pageOf, fullName),
    openPulls: () => reads.openPulls(fullName, project.pulls),
    mergedThisWeek: () => reads.mergedThisWeek(fullName, project.pulls),
  });
}
