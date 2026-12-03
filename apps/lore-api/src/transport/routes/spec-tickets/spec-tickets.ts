// GET /api/repos/{owner}/{repo}/spec-tickets — the spec tickets loop as the Loops tab shows it: the specs it is splitting, the ones whose split failed, and the ones it ticketed this week, in the shared loop sections.
import type { ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import type {
  SkippedMerge,
  TicketsRow,
} from "@re-cinq/lore-shared/loops/sections/spec-tickets-sections.js";
import { loopRunsOf, type FloorRunPageOf } from "../floor/floor-runs.js";
import { onboardedProject } from "../repos/github-read.js";
import { loopReadRoute } from "../loops/loop-read-route.js";
import { loopSectionsSchema, RefRowSchema } from "../loops/loop-sections.js";

const TicketsRowSchema = RefRowSchema satisfies z.ZodType<TicketsRow>;

/** Spec tickets in the shared loop sections: Current, a spec being split now; Parked, a spec whose newest run failed; Recently addressed, the specs ticketed in the last seven days and the merges that started no run. Backlog and Awaiting merge stay empty: the loop starts on a merge, and files issues rather than pull requests. */
export const SpecTicketsSchema = loopSectionsSchema(TicketsRowSchema);

/** Merges that started no run since the given time, newest first. */
export type ReadSkips = (
  repo: string,
  since: string,
) => Promise<readonly SkippedMerge[]>;

export function specTicketsRoute(
  pageOf: FloorRunPageOf,
  readSkips: ReadSkips,
): ServerRoute {
  return loopReadRoute({
    segment: "spec-tickets",
    schema: SpecTicketsSchema,
    name: "SpecTickets",
    description:
      "The spec tickets loop: the specs being split into issues, the ones whose split failed, and the ones ticketed this week, in the shared loop sections",
    read: async (fullName) =>
      (await onboardedProject(fullName)).loops.sections("tickets", {
        runs: loopRunsOf(pageOf, fullName),
        skips: (since) => readSkips(fullName, since),
      }),
  });
}
