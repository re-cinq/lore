import type { Pool } from "pg";
import type { Request, ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import {
  zodResponse,
  type ZodResponseOptions,
} from "../../http/zod-response.js";
import { bearerScope, principalOf } from "../../http/bearer-scope.js";
import type { Principal } from "../../http/auth.js";
import { zodValidate } from "../../http/zod-validate.js";
import { repoLevel } from "../../http/repo-guard.js";
import { withPool } from "../with-pool.js";
import { githubIdentity } from "../../../work/repo/github-repo-identity.js";
import { ciAuthMode } from "../../../work/ci-auth-mode.js";
import {
  repoWorkflowMoved,
  rotateRepoCiToken,
  type CiTokenAsker,
  type RepoIdentityOf,
} from "../../../work/tokens/repo-ci-token.js";

const RepoCiTokenSchema = z.object({
  /** The raw key, shown once: only its sha256 is stored. Empty when none was minted (FR-552). */
  token: z.string(),
  /** The install's CI auth mode, which onboarding writes into the repository's LORE_CI_AUTH variable (FR-448, FR-484). */
  ci_auth: z.enum(["identity", "token"]),
  /** Whether the repository's workflows were moved onto identity tokens, so onboarding must keep the moved form (FR-513). */
  workflow_moved: z.boolean(),
});

/** `purpose=repair` is the ingest-secret repair asking: on an install in identity mode it gets the mode and no key (FR-552). */
const RepoCiTokenQuery = z.object({
  purpose: z.enum(["repair"]).optional(),
});

const OPTIONS = {
  ...bearerScope("admin"),
  ...repoLevel("admin"),
  validate: { query: zodValidate(RepoCiTokenQuery) },
};

const DOC: ZodResponseOptions = {
  name: "RepoCiToken",
  status: 201,
  description:
    "A fresh CI key for the repository, bound to its GitHub numeric id. On an install in token mode, a key the stations ask for with their own token revokes none: the repository's older keys are revoked once a newer one has authenticated a request, when they are a day old and a day idle. A key a person asks for revokes the earlier keys people were handed, and no other: a key the stations or the shared install token asked for, or one an earlier release minted, is not revoked by it and is revoked by hand on the tokens route when it must stop working at once. A request with the shared install token, and every request on an install in identity mode, revokes every earlier key of the repository. With `purpose=repair` on an install in identity mode the answer is 200 with an empty token: no key is minted or revoked and nothing is recorded",
  errors: [400, 404, 409],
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
      const answer = await answerCiToken(pool, request, identityOf);

      return h.response(answer).code(answer.token === "" ? 200 : 201);
    }),
  };
}

/** The repair changes no repository's CI authentication on an install in identity mode: a key minted there is written nowhere, and minting it would revoke a key the repository still sends and record a mode on its row (FR-552). */
async function answerCiToken(
  pool: Pool,
  request: Request,
  identityOf: RepoIdentityOf,
) {
  const repo = `${request.params.owner}/${request.params.repo}`;
  const ciAuth = ciAuthMode(process.env);
  const workflowMoved = await repoWorkflowMoved(pool, repo);

  if (request.query.purpose === "repair" && ciAuth === "identity") {
    return { token: "", ci_auth: ciAuth, workflow_moved: workflowMoved };
  }
  const principal = principalOf(request);
  const token = await rotateRepoCiToken(pool, repo, identityOf, {
    createdBy: principal.user?.login ?? "lore",
    ciAuth,
    askedBy: askerOf(principal),
  });

  return { token, ci_auth: ciAuth, workflow_moved: workflowMoved };
}

/** The stations' own token writes the key into the repository's secret and keeps no copy. A person's session or a stored token hands the key's text to its caller. What is left on this route is the install's shared token, which a station without LORE_STATION_TOKEN and a person both send (#4342). */
function askerOf(principal: Principal): CiTokenAsker {
  if (principal.stations) {
    return "stations";
  }

  return principal.user || principal.tokenHash ? "person" : "shared-token";
}
