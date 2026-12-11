import type { Request, ServerRoute } from "@hapi/hapi";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { AuditPort } from "@re-cinq/lore-shared/project/audit/audit-port.js";
import type { Project } from "@re-cinq/lore-shared";
import { z } from "zod";
import { auditGithubWrite } from "../../http/github-write-audit.js";
import { principalOf } from "../../http/bearer-scope.js";
import { RepoParams } from "./git-pull-read-routes.js";
import { openPull, editPull } from "./git-pull-write-routes.js";
import { serviceRoute, type ServiceRoute } from "./station-service-route.js";

// The git writes a station service that is not Lore's makes through lore-api, made by Lore's App and audited by token (ADR-056).

const GIT = "/api/repos/{owner}/{repo}/git";

export function gitWriteRoutes(audit: AuditPort): ServerRoute[] {
  return [createBranch, resetBranch, commit, openPull, editPull].map((spec) =>
    serviceRoute(spec, "repository", (request, repo, answer) =>
      auditGit(audit, { spec, request, repo, answer }),
    ),
  );
}

const BranchHeadSchema = z.object({ name: z.string(), sha: z.string() });
const BranchBody = z.object({
  name: z.string().min(1),
  sha: z.string().min(1),
});

const createBranch: ServiceRoute = {
  method: "POST",
  path: `${GIT}/branches`,
  level: "write",
  params: RepoParams,
  payload: BranchBody,
  schema: BranchHeadSchema,
  errors: [409],
  doc: {
    name: "GitBranchCreated",
    description: "The branch, created at the sha",
  },
  answer: (project, request) => {
    const { name, sha } = request.payload as z.infer<typeof BranchBody>;

    return project.repo.createBranchAt(name, sha);
  },
};

const ResetBody = BranchBody.extend({
  expectedSha: z.string().min(1).optional(),
  backupTag: z.string().min(1).optional(),
});
const resetBranch: ServiceRoute = {
  method: "PUT",
  path: `${GIT}/branch`,
  level: "write",
  params: RepoParams,
  payload: ResetBody,
  schema: BranchHeadSchema,
  errors: [403, 409],
  doc: {
    name: "GitBranchReset",
    description:
      "The branch, moved to the sha; never the default branch. With backupTag, which needs expectedSha, the tag is made at expectedSha and the branch moved in one atomic update, a 409 when the branch moved or the tag exists",
  },
  answer: async (project, request) => {
    const { name, sha, expectedSha, backupTag } = request.payload as z.infer<
      typeof ResetBody
    >;

    enforceTrue(
      backupTag === undefined || expectedSha !== undefined,
      apiError(400),
      "backupTag needs expectedSha",
    );
    await refuseDefaultBranch(
      project,
      name,
      "the default branch cannot be reset",
    );

    return project.repo.resetBranch(name, sha, { expectedSha, backupTag });
  },
};

const PathSchema = z.string().min(1);
const GitChangeSchema = z.union([
  z.strictObject({
    path: PathSchema,
    mode: z.enum(["100644", "100755", "120000"]),
    text: z.string(),
  }),
  z.strictObject({
    path: PathSchema,
    mode: z.enum(["100644", "100755", "120000"]),
    base64: z.string(),
  }),
  z.strictObject({
    path: PathSchema,
    mode: z.literal("160000"),
    sha: z.string().min(1),
  }),
  z.strictObject({
    path: PathSchema,
    delete: z.literal(true), // eslint-disable-line re-lint/no-flag-params -- the wire constant of a deletion, not a switch
  }),
]);
const CommitBody = z.object({
  branch: z.string().min(1),
  message: z.string().min(1),
  changes: z.array(GitChangeSchema).min(1).max(500),
  expectedHeadSha: z.string().min(1).optional(),
});
const commit: ServiceRoute = {
  method: "POST",
  path: `${GIT}/commits`,
  level: "write",
  params: RepoParams,
  payload: CommitBody,
  schema: z.object({ sha: z.string() }),
  errors: [403, 409],
  doc: {
    name: "GitCommitted",
    description:
      "One commit of the changes on the branch; never the default branch",
  },
  answer: async (project, request) => {
    const { branch, ...draft } = request.payload as z.infer<typeof CommitBody>;

    await refuseDefaultBranch(
      project,
      branch,
      "the default branch takes no commit",
    );

    return project.repo.commitChanges(branch, draft);
  },
};

async function refuseDefaultBranch(
  project: Project,
  name: string,
  message: string,
): Promise<void> {
  const { defaultBranch } = await project.repo.repository();

  enforceTrue(name !== defaultBranch, apiError(403), message);
}

interface Written {
  spec: ServiceRoute;
  request: Request;
  repo: string;
  answer: object;
}

async function auditGit(
  audit: AuditPort,
  { spec, request, repo, answer }: Written,
): Promise<void> {
  await auditGithubWrite(audit, principalOf(request), {
    repo,
    route: `${spec.method} ${spec.path}`,
    target: targetOf(request, answer),
  });
}

function targetOf(request: Request, answer: object): string {
  const payload = request.payload as { name?: string; branch?: string };

  return "number" in answer
    ? `pull ${answer.number}`
    : `branch ${payload.name ?? payload.branch}`;
}
