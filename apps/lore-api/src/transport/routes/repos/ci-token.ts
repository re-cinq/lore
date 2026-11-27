import type { Pool } from "pg";
import type { Request, ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import {
  zodResponse,
  type ZodResponseOptions,
} from "../../http/zod-response.js";
import { bearerScope, principalOf } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { withPool } from "../with-pool.js";
import { githubIdentity } from "../../../work/repo/github-repo-identity.js";
import { ciAuthMode } from "../../../work/ci-auth-mode.js";
import {
  repoWorkflowMoved,
  rotateRepoCiToken,
  type RepoIdentityOf,
} from "../../../work/tokens/repo-ci-token.js";

const RepoCiTokenSchema = z.object({
  /** The raw key, shown once: only its sha256 is stored. */
  token: z.string(),
  /** The install's CI auth mode, which onboarding writes into the repository's LORE_CI_AUTH variable (FR-448, FR-484). */
  ci_auth: z.enum(["identity", "token"]),
  /** Whether the repository's workflows were moved onto identity tokens, so onboarding must keep the moved form (FR-513). */
  workflow_moved: z.boolean(),
});

const OPTIONS = { ...bearerScope("admin"), ...repoLevel("admin") };

const DOC: ZodResponseOptions = {
  name: "RepoCiToken",
  status: 201,
  description:
    "A fresh CI key for the repository, bound to its GitHub numeric id; every earlier key of the repository is revoked",
  errors: [404, 409],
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
    handler: withPool(getPool, async (pool, request, h) =>
      h.response(await mintCiToken(pool, request, identityOf)).code(201),
    ),
  };
}

async function mintCiToken(
  pool: Pool,
  request: Request,
  identityOf: RepoIdentityOf,
) {
  const repo = `${request.params.owner}/${request.params.repo}`;
  const ciAuth = ciAuthMode(process.env);
  const workflowMoved = await repoWorkflowMoved(pool, repo);
  const token = await rotateRepoCiToken(pool, repo, identityOf, {
    createdBy: principalOf(request).user?.login ?? "lore",
    ciAuth,
  });

  return { token, ci_auth: ciAuth, workflow_moved: workflowMoved };
}
