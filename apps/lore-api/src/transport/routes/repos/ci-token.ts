import type { Pool } from "pg";
import type { ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import {
  zodResponse,
  type ZodResponseOptions,
} from "../../http/zod-response.js";
import { bearerScope, principalOf } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { withPool } from "../with-pool.js";
import { getOctokit } from "../../../outbound/github-client.js";
import {
  rotateRepoCiToken,
  type RepoIdentityOf,
} from "../../../work/tokens/repo-ci-token.js";

const RepoCiTokenSchema = z.object({
  /** The raw key, shown once: only its sha256 is stored. */
  token: z.string(),
});

const OPTIONS = { ...bearerScope("admin"), ...repoLevel("admin") };

const DOC: ZodResponseOptions = {
  name: "RepoCiToken",
  status: 201,
  description:
    "A fresh CI key for the repository, bound to its GitHub numeric id; every earlier key of the repository is revoked",
  errors: [404, 409],
};

/** GitHub's ids for a repository, read through the App, which may read during a person's request. */
const githubIdentity: RepoIdentityOf = async (repo) => {
  const [owner, name] = repo.split("/");
  const { repos } = (await getOctokit({ repo })).rest;
  const { data: repository } = await repos.get({ owner, repo: name });

  return {
    id: String(repository.id),
    ownerId: String(repository.owner.id),
  };
};

/** POST /api/repos/{owner}/{repo}/ci-token — mint the repository's own CI key, which onboarding and the ingest-secret repair write into its LORE_INGEST_TOKEN secret (FR-492). */
export function repoCiTokenRoute(
  getPool: () => Pool | null,
  identityOf: RepoIdentityOf = githubIdentity,
): ServerRoute {
  return {
    method: "POST",
    path: "/api/repos/{owner}/{repo}/ci-token",
    options: zodResponse(OPTIONS, RepoCiTokenSchema, DOC),
    handler: withPool(getPool, async (pool, request, h) => {
      const repo = `${request.params.owner}/${request.params.repo}`;
      const createdBy = principalOf(request).user?.login ?? "lore";
      const token = await rotateRepoCiToken(pool, repo, identityOf, createdBy);

      return h.response({ token }).code(201);
    }),
  };
}
