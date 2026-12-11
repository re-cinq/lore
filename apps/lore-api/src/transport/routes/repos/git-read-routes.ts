import type { ServerRoute } from "@hapi/hapi";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { z } from "zod";
import { getPull, listPulls, RepoParams } from "./git-pull-read-routes.js";
import { serviceRoute, type ServiceRoute } from "./station-service-route.js";

// The git reads a station service that is not Lore's makes through lore-api, by the repository's App, read-only (ADR-056).

const GIT = "/api/repos/{owner}/{repo}/git";

export function gitReadRoutes(
  login: () => Promise<string | undefined>,
): ServerRoute[] {
  return [
    repository,
    file,
    branch,
    compare,
    commits,
    commitInfo,
    commitFiles,
    checks,
    listPulls,
    getPull,
    loginRoute(login),
  ].map((spec) => serviceRoute(spec, "repository"));
}

const repository: ServiceRoute = {
  method: "GET",
  path: GIT,
  level: "read",
  params: RepoParams,
  schema: z.object({
    defaultBranch: z.string(),
    visibility: z.enum(["public", "private", "internal"]),
  }),
  doc: {
    name: "GitRepository",
    description: "The default branch and visibility of the repository",
  },
  answer: (project) => project.repo.repository(),
};

const FileQuery = z.object({
  path: z.string().min(1),
  ref: z.string().min(1).optional(),
});
const file: ServiceRoute = {
  method: "GET",
  path: `${GIT}/file`,
  level: "read",
  params: RepoParams,
  query: FileQuery,
  schema: z.object({ path: z.string(), ref: z.string(), text: z.string() }),
  doc: {
    name: "GitFile",
    description: "The text of a file at a ref, the default branch by default",
  },
  answer: async (project, request) => {
    const query = request.query as z.infer<typeof FileQuery>;
    const ref = query.ref ?? (await project.repo.defaultBranch());
    const text = await project.repo.readStrict(query.path, ref);

    enforceTrue(text !== null, apiError(404), "file not found");

    return { path: query.path, ref, text };
  },
};

const BranchQuery = z.object({ name: z.string().min(1) });
const branch: ServiceRoute = {
  method: "GET",
  path: `${GIT}/branch`,
  level: "read",
  params: RepoParams,
  query: BranchQuery,
  schema: z.object({ name: z.string(), sha: z.string() }),
  doc: { name: "GitBranch", description: "The head commit of a branch" },
  answer: async (project, request) => {
    const { name } = request.query as z.infer<typeof BranchQuery>;

    return { name, sha: await project.repo.headSha(name) };
  },
};

const ChangedFilesSchema = z.array(
  z.object({ filename: z.string(), status: z.string() }),
);
const CompareQuery = z.object({
  base: z.string().min(1),
  head: z.string().min(1),
  commits: z
    .literal("true")
    .transform(() => true)
    .optional(),
});
const compare: ServiceRoute = {
  method: "GET",
  path: `${GIT}/compare`,
  level: "read",
  params: RepoParams,
  query: CompareQuery,
  schema: z.object({
    ahead: z.number(),
    behind: z.number(),
    files: ChangedFilesSchema,
    commits: z
      .array(
        z.object({
          sha: z.string(),
          message: z.string(),
          author: z.string().nullable(),
        }),
      )
      .optional(),
  }),
  doc: {
    name: "GitCompare",
    description:
      "How far head is ahead of and behind base, and what changed; commits=true adds the first page of commits (up to 100) with their authors, and a client of an earlier release refuses a field it does not know",
  },
  answer: (project, request) => {
    const { base, head, commits } = request.query as z.infer<
      typeof CompareQuery
    >;

    return project.repo.compare(base, head, { commits });
  },
};

const MAX_COMMITS = 100;
const DEFAULT_COMMITS = 20;
const CommitsQuery = z.object({
  ref: z.string().min(1).optional(),
  limit: z.coerce // eslint-disable-line re-lint/max-member-chain -- pipeline over a value already in hand
    .number()
    .int()
    .min(1)
    .max(MAX_COMMITS)
    .default(DEFAULT_COMMITS),
});
const commits: ServiceRoute = {
  method: "GET",
  path: `${GIT}/commits`,
  level: "read",
  params: RepoParams,
  query: CommitsQuery,
  schema: z.object({
    commits: z.array(
      z.object({ sha: z.string(), message: z.string(), date: z.string() }),
    ),
  }),
  doc: {
    name: "GitCommits",
    description: "The newest commits of a ref, newest first",
  },
  answer: async (project, request) => {
    const query = request.query as z.infer<typeof CommitsQuery>;
    const ref = query.ref ?? (await project.repo.defaultBranch());
    const found = await project.pulls.listBranchCommits(ref, query.limit);

    return { commits: [...found].reverse() };
  },
};

const CommitParams = RepoParams.extend({ sha: z.string().min(1) });
const commitInfo: ServiceRoute = {
  method: "GET",
  path: `${GIT}/commits/{sha}`,
  level: "read",
  params: CommitParams,
  schema: z.object({
    sha: z.string(),
    message: z.string(),
    parents: z.array(z.string()),
  }),
  doc: {
    name: "GitCommit",
    description: "One commit's message and the shas of its parents",
  },
  answer: (project, request) =>
    project.repo.commitInfo(
      (request.params as unknown as z.infer<typeof CommitParams>).sha,
    ),
};
const commitFiles: ServiceRoute = {
  method: "GET",
  path: `${GIT}/commits/{sha}/files`,
  level: "read",
  params: CommitParams,
  schema: z.object({ files: ChangedFilesSchema }),
  doc: { name: "GitCommitFiles", description: "The files a commit changed" },
  answer: async (project, request) => {
    const { sha } = request.params as unknown as z.infer<typeof CommitParams>;

    return { files: await project.repo.commitFiles(sha) };
  },
};

const RefQuery = z.object({ ref: z.string().min(1) });
const checks: ServiceRoute = {
  method: "GET",
  path: `${GIT}/checks`,
  level: "read",
  params: RepoParams,
  query: RefQuery,
  schema: z.object({
    checkRuns: z.array(
      z.object({
        id: z.number(),
        name: z.string(),
        status: z.string(),
        conclusion: z.string().nullable(),
        app: z.string().nullable(),
      }),
    ),
    statuses: z.array(
      z.object({
        context: z.string(),
        state: z.string(),
        description: z.string().nullable(),
        targetUrl: z.string().nullable(),
      }),
    ),
  }),
  doc: {
    name: "GitChecks",
    description: "The check runs and commit statuses of a ref",
  },
  answer: (project, request) =>
    project.pulls.checksOf((request.query as z.infer<typeof RefQuery>).ref),
};

function loginRoute(login: () => Promise<string | undefined>): ServiceRoute {
  return {
    method: "GET",
    path: `${GIT}/login`,
    level: "read",
    params: RepoParams,
    schema: z.object({ login: z.string().nullable() }),
    doc: {
      name: "GitLogin",
      description:
        "The login Lore's own pull requests carry, null when unknown",
    },
    answer: async () => ({ login: (await login()) ?? null }),
  };
}
