import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { z } from "zod";
import {
  PullViewSchema,
  pullView,
  RepoParams,
} from "./git-pull-read-routes.js";
import { RepoNumberParams } from "./github-read.js";
import type { ServiceRoute } from "./station-service-route.js";

// The pull request writes of the git routes a station service that is not Lore's makes through lore-api.

const OpenBody = z.object({
  branch: z.string().min(1),
  title: z.string().min(1),
  body: z.string(),
  base: z.string().min(1).optional(),
  draft: z.boolean().optional(),
  labels: z.array(z.string().min(1)).optional(),
});

export const openPull: ServiceRoute = {
  method: "POST",
  path: "/api/repos/{owner}/{repo}/git/pulls",
  level: "write",
  params: RepoParams,
  payload: OpenBody,
  schema: PullViewSchema,
  doc: {
    name: "GitPullOpened",
    description: "The pull request that was opened",
  },
  answer: async (project, request) => {
    const { branch, title, body, base, draft, labels } =
      request.payload as z.infer<typeof OpenBody>;
    const { defaultBranch } = await project.repo.repository();
    const pull = await project.pulls.open(branch, {
      title,
      body,
      base: base ?? defaultBranch,
      draft,
      labels,
    });

    return pullView(pull);
  },
};

const EditBody = z.object({
  title: z.string().min(1).optional(),
  body: z.string().optional(),
  base: z.string().min(1).optional(),
  state: z.enum(["open", "closed"]).optional(),
});

export const editPull: ServiceRoute = {
  method: "PATCH",
  path: "/api/repos/{owner}/{repo}/git/pulls/{number}",
  level: "write",
  params: RepoNumberParams,
  payload: EditBody,
  schema: PullViewSchema,
  doc: {
    name: "GitPullEdited",
    description: "The pull request as it stands after the edit",
  },
  answer: async (project, request) => {
    const { number } = request.params as unknown as RepoNumberParams;
    const edit = request.payload as z.infer<typeof EditBody>;

    enforceTrue(Object.keys(edit).length > 0, apiError(400), "nothing to edit");

    return pullView(await project.pulls.update(number, edit));
  },
};
