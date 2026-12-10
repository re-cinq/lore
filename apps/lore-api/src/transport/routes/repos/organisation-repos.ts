import type { Request, ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import type { OrganisationRepo } from "../../../work/repo/organisation-repos.js";
import { bearerScope } from "../../http/bearer-scope.js";
import {
  readableReposOf,
  repoLevel,
  SPANS_REPOS,
} from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";

export type { OrganisationRepo };

// Every repository the App reaches, onboarded or not, for a caller that has to pick one to onboard or to read.

const OrganisationRepos = z.object({
  repositories: z.array(
    z.object({
      fullName: z.string(),
      owner: z.string(),
      name: z.string(),
      visibility: z.enum(["public", "private", "internal"]).nullable(),
      onboarded: z.boolean(),
    }),
  ),
});

const OPTIONS = zodResponse(
  { ...bearerScope("read"), ...repoLevel("read", SPANS_REPOS) },
  OrganisationRepos,
  {
    name: "OrganisationRepos",
    description:
      "The repositories the GitHub App reaches that the caller may read, by full name, each told onboarded or not",
  },
);

export function organisationReposRoute(
  repos: () => Promise<OrganisationRepo[]>,
): ServerRoute {
  return {
    method: "GET",
    path: "/api/github/repositories",
    options: OPTIONS,
    handler: async (request) => ({
      repositories: readableOnly(await repos(), request).sort(byFullName),
    }),
  };
}

function readableOnly(all: OrganisationRepo[], request: Request) {
  const readable = readableReposOf(request);

  if (!readable) {
    return all;
  }
  const names = new Set(readable.map((name) => name.toLowerCase()));

  return all.filter((repo) => names.has(repo.fullName.toLowerCase()));
}

function byFullName(a: OrganisationRepo, b: OrganisationRepo): number {
  return a.fullName.localeCompare(b.fullName);
}
