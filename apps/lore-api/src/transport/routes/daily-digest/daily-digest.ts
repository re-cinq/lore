// GET /api/repos/{owner}/{repo}/daily-digest — the daily digest as the Loops tab shows it: the posts that went out for the repository this week, in the shared loop sections.
import type { Pool } from "pg";
import type { ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import { floorIfConfigured } from "@re-cinq/lore-shared/floor/floor-client.js";
import type { DigestRow } from "@re-cinq/lore-shared/loops/sections/daily-digest-sections.js";
import {
  capSections,
  type SectionLimits,
} from "@re-cinq/lore-shared/loops/loop-sections.js";
import { projectOn } from "../../../outbound/project-boot.js";
import { withPool } from "../with-pool.js";
import { repoOf } from "../repos/station-helpers.js";
import { enforceRepoRow } from "../loops/loop-switch.js";
import { loopReadOptions } from "../loops/loop-read-route.js";
import { loopRowFields, loopSectionsSchema } from "../loops/loop-sections.js";

const DigestRowSchema = z.object({
  /** The day the digest was posted, `2026-10-23`. */
  ref: z.string(),
  /** `state`: `claimed` while it is being posted, `posted`, or `failed`. */
  ...loopRowFields,
}) satisfies z.ZodType<DigestRow>;

/** The daily digest in the shared loop sections: Current, a post going out now; Parked, the newest post when it failed; Recently addressed, the posts that went out this week. Backlog and Awaiting merge stay empty. */
export const DailyDigestSchema = loopSectionsSchema(DigestRowSchema);

/** A week of posts, newest first: one a day at most per scheduled time. */
const POSTS_SQL = `SELECT run_id, status, posted_at
       FROM lore.digest_posts
      WHERE repo = $1 AND posted_at > now() - interval '7 days'
      ORDER BY posted_at DESC
      LIMIT 30`;

/** The run a digest post's visit belongs to: the posting station records its own visit id, and the Loops tab links the run. */
export type RunOfVisit = (visitId: string) => Promise<string | null>;

const OPTIONS = loopReadOptions({
  schema: DailyDigestSchema,
  name: "DailyDigest",
  description:
    "The daily digest: the posts that went out for the repository this week, in the shared loop sections",
});

/** Read on the route's own pool: the repository's row must match by its exact name, as the posts are stored under it, and a failed read is a plain 500 rather than a GitHub failure. */
export function dailyDigestRoute(
  getPool: () => Pool | null,
  runOfVisit: RunOfVisit = floorRunOfVisit,
): ServerRoute {
  return {
    method: "GET",
    path: "/api/repos/{owner}/{repo}/daily-digest",
    options: OPTIONS,
    handler: withPool(getPool, async (pool, request, h) => {
      const repo = repoOf(request.params);

      await enforceRepoRow(pool, repo);
      const project = await projectOn(pool, repo);
      const sections = await project.loops.sections("digest", {
        posts: () => postsOf(pool, repo, runOfVisit),
      });

      return h.response(capSections(sections, request.query as SectionLimits));
    }),
  };
}

async function postsOf(pool: Pool, repo: string, runOfVisit: RunOfVisit) {
  const { rows } = await pool.query<{
    run_id: string;
    status: string;
    posted_at: Date | string;
  }>(POSTS_SQL, [repo]);

  return Promise.all(
    rows.map(async (row) => ({
      runId: await runOfVisit(row.run_id),
      status: row.status,
      postedAt: new Date(row.posted_at).toISOString(),
    })),
  );
}

/** A visit the floor no longer knows, or a floor that cannot answer, leaves the row without a run link rather than failing the read. */
async function floorRunOfVisit(visitId: string): Promise<string | null> {
  const stationRuns = floorIfConfigured()?.stationRuns;
  const visit = await stationRuns?.get(visitId).catch(() => null);

  return visit?.runId ?? null;
}
