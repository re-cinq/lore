// A repository's changelog (specs/repo-changelog FR6, FR7): its weeks newest first, the finished ones from lore.changelog_weeks with their introductions, the current week and any week nothing stored yet read live from GitHub; once it has releases, its releases newest first with what is unreleased.
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import type { z } from "zod";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { changelogPage } from "@re-cinq/lore-shared/changelog/changelog-page.js";
import {
  hasReleases,
  releasesPage,
} from "@re-cinq/lore-shared/changelog/releases-page.js";
import type { Project } from "@re-cinq/lore-shared";
import { projectOn } from "../../../outbound/project-boot.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { withPool } from "../with-pool.js";
import {
  ChangelogPageSchema,
  ChangelogQuerySchema,
  ReleaseCursor,
  WeekKey,
} from "./changelog-schema.js";

const CHANGELOG_OPTIONS = zodResponse(
  {
    ...bearerScope("read"),
    ...repoLevel("read"),
    validate: { query: zodValidate(ChangelogQuerySchema) },
  },
  ChangelogPageSchema,
  {
    name: "ChangelogPage",
    description:
      "A page of the repository's weeks, newest first: what merged and closed in each, with the introduction written once the week ended. A repository with releases answers mode releases instead: its releases newest first and, on the first page, what is unreleased.",
    errors: [400],
  },
);

export function changelogRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: "/api/repos/{owner}/{repo}/changelog",
    options: CHANGELOG_OPTIONS,
    handler: withPool(getPool, serveChangelog),
  };
}

async function serveChangelog(
  pool: Pool,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const project = await projectOn(
    pool,
    `${request.params.owner}/${request.params.repo}`,
  );
  const query = request.query as z.infer<typeof ChangelogQuerySchema>;
  const [settings, latest] = await Promise.all([
    project.settings.rawSettings(),
    project.changelog.latestRelease(),
  ]);

  return h.response(
    hasReleases(settings, latest)
      ? await releasePage(project, query)
      : await weekPage(project, query),
  );
}

function releasePage(
  project: Project,
  query: z.infer<typeof ChangelogQuerySchema>,
) {
  enforceTrue(
    query.before === undefined || ReleaseCursor.safeParse(query.before).success,
    apiError(400),
    "before is the end of a release, not a week",
  );

  return releasesPage(query, {
    now: () => new Date(),
    stored: (page) => project.changelog.releases(page),
    closedWork: (since) => closedWorkSince(project, since),
  });
}

function weekPage(
  project: Project,
  query: z.infer<typeof ChangelogQuerySchema>,
) {
  enforceTrue(
    query.before === undefined || WeekKey.safeParse(query.before).success,
    apiError(400),
    "before is a week",
  );

  return changelogPage(query, {
    now: () => new Date(),
    stored: (page) => project.changelog.weeks(page),
    closedWork: (since) => closedWorkSince(project, since),
  });
}

async function closedWorkSince(project: Project, since: string) {
  const [merged, closed] = await Promise.all([
    project.pulls.listMergedSince(since),
    project.issues.list({ state: "closed", since }),
  ]);

  return { merged, closed };
}
