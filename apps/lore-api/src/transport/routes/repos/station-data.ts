import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import type { IssueFilter } from "@re-cinq/lore-shared/project/lib/github-port.js";
import { rethrowBoom, apiError } from "@re-cinq/lore-shared/http/api-error.js";
import type { Pool } from "pg";
import { z } from "zod";
import { projectFor } from "../../../outbound/project-boot.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { stationServiceRepoLevel } from "../../http/onboarded-repo-guard.js";
import {
  driftTasksRoute,
  openLikeTasksRoute,
  createRepoTaskRoute,
} from "./station-task-routes.js";
import {
  detailFlag,
  IssueListRowSchema,
  listedRowsOf,
  detailedRowsOf,
} from "../issues/issue-detail.js";
import {
  createIssueRoute,
  createBranchRoute,
  commitRoute,
  createPullRoute,
} from "./station-write-routes.js";
import { addSubIssueRoute, updateIssueRoute } from "./station-issue-links.js";
import { storyIssueRoutes } from "./story-issue-routes.js";
import type { AuditPort } from "@re-cinq/lore-shared/project/audit/audit-port.js";
import { gitWriteRoutes } from "./git-write-routes.js";
import { gitReadRoutes } from "./git-read-routes.js";
import { organisationReposRoute } from "./organisation-repos.js";
import { organisationRepos } from "../../../work/repo/organisation-repos.js";
import { DB_UNAVAILABLE } from "../common-schemas.js";
import { loreOwnLogin } from "@re-cinq/lore-shared/project/github-installations/lore-own-login.js";
import { auditOn } from "./pool-audit.js";
import { repoOf, fail } from "./station-helpers.js";

export {
  driftTasksRoute,
  openLikeTasksRoute,
  createRepoTaskRoute,
} from "./station-task-routes.js";
export { repoOf, fail } from "./station-helpers.js";

// Data endpoints a station pod (its own image, no Postgres/GitHub App creds — ADR-031 D6/D7) reaches over HTTP via the shared Project facade; declared since an undeclared body is uncheckable across that image boundary.

const OnboardedSchema = z.object({ onboarded: z.boolean() });
const LabelListSchema = z.object({ labels: z.array(z.string()) });
const CiConclusionSchema = z.object({
  conclusion: z.enum(["success", "failure", "pending", "none"]),
});

export function stationDataRoutes(getPool: () => Pool | null): ServerRoute[] {
  const audit = auditOn(getPool);

  return [
    repoOnboardedRoute(),
    listIssuesRoute(),
    listLabelsRoute(),
    createIssueRoute(),
    addSubIssueRoute(),
    updateIssueRoute(audit),
    createBranchRoute(),
    commitRoute(),
    createPullRoute(),
    ciConclusionRoute(),
    driftTasksRoute(),
    openLikeTasksRoute(),
    createRepoTaskRoute(),
    ...auditedStationRoutes(audit),
    ...stationReadRoutes(getPool),
  ];
}

function auditedStationRoutes(audit: AuditPort): ServerRoute[] {
  return [...storyIssueRoutes(audit), ...gitWriteRoutes(audit)];
}

function stationReadRoutes(getPool: () => Pool | null): ServerRoute[] {
  return [
    ...gitReadRoutes(loreOwnLogin),
    organisationReposRoute(organisationReader(getPool)),
  ];
}

function organisationReader(getPool: () => Pool | null) {
  return async () => {
    const pool = getPool();

    enforceTrue(pool, apiError(503), DB_UNAVAILABLE);

    return organisationRepos(pool);
  };
}

const READ_OPTIONS = { ...bearerScope("read"), ...repoLevel("read") };

function repoOnboardedRoute(): ServerRoute {
  return {
    method: "GET",
    path: "/api/repos/{owner}/{repo}/onboarded",
    options: zodResponse(READ_OPTIONS, OnboardedSchema, {
      name: "RepoOnboarded",
      description: "Whether the repo has completed onboarding",
    }),
    handler: async (request, h) => {
      try {
        const p = await projectFor(repoOf(request.params));

        return h.response({ onboarded: await p.settings.isOnboarded() });
      } catch (err) {
        return fail(h, err);
      }
    },
  };
}

const IssueListSchema = z.object({ issues: z.array(IssueListRowSchema) });

// `labels` is GitHub's comma-separated all-of filter, passed through as a list.
const IssueListQuery = z.object({
  state: z.enum(["open", "closed", "all"]).optional(),
  labels: z.string().optional(),
  creator: z.string().min(1).optional(),
  detail: detailFlag,
});
const LIST_ISSUES_OPTIONS = zodResponse(
  {
    ...bearerScope("read"),
    ...stationServiceRepoLevel("read"),
    validate: { query: zodValidate(IssueListQuery) },
  },
  IssueListSchema,
  {
    name: "RepoIssueList",
    description:
      "The repo's issues; detail=true adds each row's body and author",
    errors: [400],
  },
);

function listIssuesRoute(): ServerRoute {
  return {
    method: "GET",
    path: "/api/repos/{owner}/{repo}/issues",
    options: LIST_ISSUES_OPTIONS,
    handler: async (request, h) => {
      try {
        const p = await projectFor(repoOf(request.params));
        const { detail } = request.query as z.infer<typeof IssueListQuery>;
        const issues = await p.issues.list(issueFilterOf(request));

        return h.response({
          issues: (detail ? detailedRowsOf : listedRowsOf)(issues),
        });
      } catch (err) {
        return fail(h, err);
      }
    },
  };
}

function issueFilterOf(request: Request): IssueFilter {
  const { state, labels, creator } = request.query as z.infer<
    typeof IssueListQuery
  >;

  return {
    state: state ?? "open",
    ...(labels ? { labels: labels.split(",").filter(Boolean) } : {}),
    ...(creator ? { creator } : {}),
  };
}

function listLabelsRoute(): ServerRoute {
  return {
    method: "GET",
    path: "/api/repos/{owner}/{repo}/labels",
    options: zodResponse(READ_OPTIONS, LabelListSchema, {
      name: "RepoLabelList",
      description: "The repo's labels",
    }),
    handler: async (request, h) => {
      try {
        const p = await projectFor(repoOf(request.params));

        return h.response({ labels: await p.issues.listLabels() });
      } catch (err) {
        return fail(h, err);
      }
    },
  };
}

function ciConclusionRoute(): ServerRoute {
  return {
    method: "GET",
    path: "/api/repos/{owner}/{repo}/ci-conclusion",
    options: zodResponse(READ_OPTIONS, CiConclusionSchema, {
      name: "RepoCiConclusion",
      description: "CI's verdict for a ref",
    }),
    handler: (request, h) => serveCiConclusion(request, h),
  };
}

/** CI's verdict for one ref. A missing `ref` is the caller's error, so its refusal keeps its own status rather than being flattened into the uniform 500. */
async function serveCiConclusion(
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  try {
    const ref = (request.query.ref as string | undefined) ?? "";

    enforceTrue(ref, apiError(400), "ref required");
    const p = await projectFor(repoOf(request.params));

    return h.response({ conclusion: await p.pulls.ciConclusion(ref) });
  } catch (err) {
    // A guard's refusal already carries its status; only an unexpected failure is this block's to shape.
    rethrowBoom(err);

    return fail(h, err);
  }
}
