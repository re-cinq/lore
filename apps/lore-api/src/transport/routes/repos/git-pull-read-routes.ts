import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { PullRef } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { z } from "zod";
import { RepoNumberParams } from "./github-read.js";
import type { ServiceRoute } from "./station-service-route.js";

// The pull request reads of the git routes a station service that is not Lore's makes through lore-api.

export const PullViewSchema = z.object({
  number: z.number(),
  title: z.string(),
  state: z.enum(["open", "closed", "merged"]),
  branch: z.string(),
  baseBranch: z.string().nullable(),
  headSha: z.string().nullable(),
  draft: z.boolean(),
  url: z.string(),
  author: z.string().nullable(),
  body: z.string().nullable(),
  createdAt: z.string().nullable(),
  mergedAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  labels: z.array(z.string()),
});

export const RepoParams = z.object({
  owner: z.string().min(1),
  repo: z.string().min(1),
});
const PullsQuery = z.object({
  head: z.string().min(1),
  state: z.enum(["open", "closed"]).optional(),
});

export const listPulls: ServiceRoute = {
  method: "GET",
  path: "/api/repos/{owner}/{repo}/git/pulls",
  level: "read",
  params: RepoParams,
  query: PullsQuery,
  schema: z.object({ pulls: z.array(PullViewSchema) }),
  doc: {
    name: "GitPulls",
    description: "The pull requests of a head branch, newest first",
  },
  answer: async (project, request) => {
    const { head, state } = request.query as z.infer<typeof PullsQuery>;

    return { pulls: pullsOf(await project.pulls.listByHead(head), state) };
  },
};

export const getPull: ServiceRoute = {
  method: "GET",
  path: "/api/repos/{owner}/{repo}/git/pulls/{number}",
  level: "read",
  params: RepoNumberParams,
  schema: PullViewSchema,
  doc: { name: "GitPull", description: "One pull request" },
  answer: async (project, request) => {
    const { number } = request.params as unknown as RepoNumberParams;
    const pull = await project.pulls.get(number);

    enforceTrue(pull !== null, apiError(404), "pull request not found");

    return pullView(pull);
  },
};

function pullsOf(pulls: PullRef[], state?: "open" | "closed") {
  if (state === "open") {
    return pulls.filter((pull) => pull.state === "open").map(pullView);
  }

  if (state === "closed") {
    return pulls
      .filter((pull) => pull.state !== "open")
      .sort(byClosedAtNewest)
      .map(pullView);
  }

  return pulls.map(pullView);
}

function byClosedAtNewest(a: PullRef, b: PullRef): number {
  return (b.closedAt ?? "").localeCompare(a.closedAt ?? "");
}

export function pullView(pull: PullRef) {
  return { ...pullIdentity(pull), ...pullTimes(pull) };
}

function pullIdentity(pull: PullRef) {
  return {
    number: pull.number,
    title: pull.title,
    state: pull.state,
    branch: pull.branch,
    url: pull.url,
    labels: pull.labels,
    draft: pull.draft ?? false,
    baseBranch: pull.baseBranch ?? null,
    headSha: pull.headSha ?? null,
    author: pull.author ?? null,
    body: pull.body ?? null,
  };
}

function pullTimes(pull: PullRef) {
  return {
    createdAt: pull.createdAt ?? null,
    mergedAt: pull.mergedAt ?? null,
    closedAt: pull.closedAt ?? null,
  };
}
