import type { Request, ServerRoute } from "@hapi/hapi";
import type { AuditPort } from "@re-cinq/lore-shared/project/audit/audit-port.js";
import { z } from "zod";
import { auditGithubWrite } from "../../http/github-write-audit.js";
import { OkSchema } from "../../http/ok-schema.js";
import { principalOf } from "../../http/bearer-scope.js";
import { RepoNumberParams } from "./github-read.js";
import { serviceRoute, type ServiceRoute } from "./station-service-route.js";

// The issue work a station service that is not Lore's does through lore-api, made by Lore's App and audited by token (ADR-056).

const numberOf = (request: Request) =>
  (request.params as unknown as RepoNumberParams).number;

export function storyIssueRoutes(audit: AuditPort): ServerRoute[] {
  return [addLabels, removeLabel, listComments, addComment, permission].map(
    (spec) => storyRoute(audit, spec),
  );
}

const LabelsBody = z.object({
  labels: z.array(z.string().min(1)).min(1).max(20),
});
const addLabels: ServiceRoute = {
  method: "POST",
  path: "/api/repos/{owner}/{repo}/issues/{number}/labels",
  level: "write",
  params: RepoNumberParams,
  payload: LabelsBody,
  schema: OkSchema,
  doc: { name: "IssueLabelsAdded", description: "The labels are on the issue" },
  answer: async (project, request) => {
    const { labels } = request.payload as z.infer<typeof LabelsBody>;

    await Promise.all(
      labels.map((label) => project.issues.addLabel(numberOf(request), label)),
    );

    return { ok: true };
  },
};

const LabelParams = RepoNumberParams.extend({ label: z.string().min(1) });
const removeLabel: ServiceRoute = {
  method: "DELETE",
  path: "/api/repos/{owner}/{repo}/issues/{number}/labels/{label}",
  level: "write",
  params: LabelParams,
  schema: OkSchema,
  doc: { name: "IssueLabelRemoved", description: "The label is off the issue" },
  answer: async (project, request) => {
    const { label } = request.params as unknown as z.infer<typeof LabelParams>;

    await project.issues.removeLabel(numberOf(request), label);

    return { ok: true };
  },
};

const CommentsSchema = z.object({
  comments: z.array(
    z.object({
      id: z.number(),
      author: z.object({ login: z.string(), id: z.number() }),
      body: z.string(),
      createdAt: z.string(),
      updatedAt: z.string(),
    }),
  ),
});
const listComments: ServiceRoute = {
  method: "GET",
  path: "/api/repos/{owner}/{repo}/issues/{number}/comments",
  level: "read",
  params: RepoNumberParams,
  schema: CommentsSchema,
  doc: {
    name: "IssueComments",
    description: "Every comment, the bot's included",
  },
  answer: async (project, request) => ({
    comments: await project.issues.everyComment(numberOf(request)),
  }),
};

const CommentBody = z.object({ body: z.string().min(1) });
const PostedCommentSchema = z.object({ id: z.number(), url: z.string() });
const addComment: ServiceRoute = {
  method: "POST",
  path: "/api/repos/{owner}/{repo}/issues/{number}/comments",
  level: "write",
  params: RepoNumberParams,
  payload: CommentBody,
  schema: PostedCommentSchema,
  doc: {
    name: "IssueCommentPosted",
    description: "The comment that was added",
  },
  answer: (project, request) =>
    project.issues.comment(
      numberOf(request),
      (request.payload as z.infer<typeof CommentBody>).body,
    ),
};

const PermissionParams = z.object({
  owner: z.string().min(1),
  repo: z.string().min(1),
  login: z.string().min(1),
});
const PermissionSchema = z.object({ login: z.string(), canWrite: z.boolean() });
const permission: ServiceRoute = {
  method: "GET",
  path: "/api/repos/{owner}/{repo}/collaborators/{login}/permission",
  level: "read",
  params: PermissionParams,
  schema: PermissionSchema,
  doc: {
    name: "CollaboratorPermission",
    description: "Whether the login can write to the repo",
  },
  answer: async (project, request) => {
    const { login } = request.params as unknown as z.infer<
      typeof PermissionParams
    >;

    return { login, canWrite: await project.issues.canWrite(login) };
  },
};

function storyRoute(audit: AuditPort, spec: ServiceRoute): ServerRoute {
  return serviceRoute(spec, "issue", (request, repo) =>
    auditWrite(audit, spec, request, repo),
  );
}

async function auditWrite(
  audit: AuditPort,
  spec: ServiceRoute,
  request: Request,
  repo: string,
): Promise<void> {
  if (spec.level === "read") {
    return;
  }
  await auditGithubWrite(audit, principalOf(request), {
    repo,
    route: `${spec.method} ${spec.path}`,
    target: `issue ${numberOf(request)}`,
  });
}
