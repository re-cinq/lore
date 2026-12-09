// The webhook of a first onboarding (#4341): the `enrol` station asks for it with the stations' token, so the App creates it in a run, never inside the request of the person who started the onboarding.

import type { Pool } from "pg";
import type { ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import {
  confirmedGithubName,
  GithubRepoName,
} from "../../../work/repo/confirmed-github-name.js";
import { ensureOwnSecretWebhook } from "../../../work/webhook/webhook-ensure.js";
import { getOctokit } from "../../../outbound/github-client.js";
import { actingOctokit } from "../../http/acting-project.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { OkFalse, OkTrue } from "../../http/ok-schema.js";
import { repoLevel } from "../../http/repo-guard.js";
import { enforceNamedOpen } from "../../http/named-repo-level.js";
import {
  zodResponse,
  type ZodResponseOptions,
} from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { withPool, type PooledHandler } from "../with-pool.js";

const OnboardingWebhookSchema = z.union([
  z.object({ ok: OkTrue, hookId: z.number(), created: z.boolean() }),
  z.object({
    ok: OkFalse,
    reason: z.string(),
    detail: z.string().optional(),
  }),
]);

/** `github_repo` is the name GitHub gives the repository now, when the row in the path still holds an earlier one. */
const WebhookBody = z
  .object({ github_repo: GithubRepoName })
  .strict()
  .nullable();

const OPTIONS = {
  ...bearerScope("admin"),
  ...repoLevel("admin"),
  validate: { payload: zodValidate(WebhookBody) },
};

const DOC: ZodResponseOptions = {
  name: "OnboardingWebhook",
  status: 200,
  description:
    "The repository's webhook after an onboarding set it, or why it could not be set; a webhook that could not be set is an answer, not an error, so the onboarding run reports it",
  errors: [409],
};

/** POST /api/repos/{owner}/{repo}/onboarding/webhook — points the repository's webhook at this deployment with the repository's own secret, sealed in `lore.repos` before GitHub is changed. Unlike the reconcile route it does not wait for the `repositoryMovesOn` switch, the hook is written on `github_repo`, or on the path's name when the body names none, once GitHub answers that name with the id the row holds (409 otherwise), and unlike `webhook/ensure` it never falls back to the shared secret: without an encryption key, a row or a readable secret it answers `ok: false` and writes nothing to GitHub. */
export function onboardingWebhookRoute(
  getPool: () => Pool | null,
): ServerRoute {
  return {
    method: "POST",
    path: "/api/repos/{owner}/{repo}/onboarding/webhook",
    options: zodResponse(OPTIONS, OnboardingWebhookSchema, DOC),
    handler: withPool(getPool, serveOnboardingWebhook),
  };
}

const serveOnboardingWebhook: PooledHandler = async (pool, request, h) => {
  const stored = `${request.params.owner}/${request.params.repo}`;
  const named = (request.payload as z.infer<typeof WebhookBody>)?.github_repo;
  const octokit = await actingOctokit(pool, () =>
    getOctokit({ repo: named ?? stored }),
  );
  const repo = await confirmedGithubName(pool, octokit, { stored, named });

  await enforceNamedOpen(request, { stored: repo.stored, repo: repo.github });

  return h.response(
    await ensureOwnSecretWebhook(repo.github, octokit, pool, repo.stored),
  );
};
