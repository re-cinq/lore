import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import type { AuditPort } from "@re-cinq/lore-shared/project/audit/audit-port.js";
import type { Project } from "@re-cinq/lore-shared";
import { z } from "zod";
import { projectFor } from "../../../outbound/project-boot.js";
import { actingEnv } from "../../http/acting-env.js";
import { auditGithubWrite } from "../../http/github-write-audit.js";
import { OkSchema } from "../../http/ok-schema.js";
import { stationServiceRepoLevel } from "../../http/onboarded-repo-guard.js";
import { bearerScope, principalOf } from "../../http/bearer-scope.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { RepoNumberParams, githubFailureResponse } from "./github-read.js";
import { repoOf } from "./station-helpers.js";

// The issue work a station service that is not Lore's does through lore-api, made by Lore's App and audited by token (ADR-056).

type Level = "read" | "write";
type Answer = (project: Project, request: Request) => Promise<object>;

interface StoryRoute {
  method: "GET" | "POST" | "DELETE";
  path: string;
  level: Level;
  params: z.ZodType;
  payload?: z.ZodType;
  schema: z.ZodType;
  doc: { name: string; description: string };
  answer: Answer;
}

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
const addLabels: StoryRoute = {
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
const removeLabel: StoryRoute = {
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
const listComments: StoryRoute = {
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
const addComment: StoryRoute = {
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
const permission: StoryRoute = {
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

function storyRoute(audit: AuditPort, spec: StoryRoute): ServerRoute {
  const options = zodResponse(
    {
      ...bearerScope(spec.level),
      ...stationServiceRepoLevel(spec.level),
      validate: {
        params: zodValidate(spec.params),
        ...(spec.payload ? { payload: zodValidate(spec.payload) } : {}),
      },
    },
    spec.schema,
    { ...spec.doc, errors: spec.payload ? [400, 404] : [404] },
  );

  return {
    method: spec.method,
    path: spec.path,
    options,
    handler: (request, h) => serve(audit, spec, request, h),
  };
}

async function serve(
  audit: AuditPort,
  spec: StoryRoute,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  try {
    const repo = repoOf(request.params);
    const project = await projectFor(repo, await actingEnv(request));
    const answer = await spec.answer(project, request);

    await auditWrite(audit, spec, request, repo);

    return h.response(answer);
  } catch (err) {
    return githubFailureResponse(err, h, "issue");
  }
}

async function auditWrite(
  audit: AuditPort,
  spec: StoryRoute,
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
