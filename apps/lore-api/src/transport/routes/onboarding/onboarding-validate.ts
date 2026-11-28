// The check after an onboarding pull request merges, posted by the stations: it sets the webhook, waits for GitHub's ping, and keeps the result, whose first-ingest check is judged on every read.
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import type { Octokit } from "octokit";
import { z } from "zod";
import { actingOctokit } from "../../http/acting-project.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import {
  validationOf,
  type IngestStart,
  type StoredValidation,
} from "@re-cinq/lore-shared";
import { getOctokit } from "../../../outbound/github-client.js";
import { ensureLoreWebhook } from "../../../work/webhook/webhook-ensure.js";
import {
  PING_WINDOW,
  pingDeliveryOf,
  type HookDeliveries,
} from "../../../work/webhook/ping-delivery.js";
import {
  validateOnboarding,
  type OnboardingValidationDeps,
} from "../../../work/repo/onboarding-validation.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { DB_UNAVAILABLE } from "../common-schemas.js";
import { poolForEnsure } from "../webhooks/webhook.js";

export interface OnboardingValidateDeps {
  now(): Date;
  validate(repo: string, ingest: IngestStart): Promise<StoredValidation>;
  save(repo: string, validation: StoredValidation): Promise<void>;
  lastIngestedAt(repo: string): Promise<Date | null>;
}

const IngestStartSchema = z.object({
  started: z.array(z.string()),
  gaps: z.array(z.object({ step: z.string(), error: z.string() })),
});

const ValidateBody = z.object({ ingest: IngestStartSchema }).strict();

const CheckSchema = z.object({
  status: z.enum(["passed", "failed", "waiting"]),
  detail: z.string(),
});

export const OnboardingValidationSchema = z.object({
  at: z.string(),
  webhook: CheckSchema,
  roundTrip: CheckSchema,
  ingestion: CheckSchema,
});

const OPTIONS = zodResponse(
  {
    ...bearerScope("write"),
    ...repoLevel("admin"),
    validate: { payload: zodValidate(ValidateBody) },
  },
  OnboardingValidationSchema,
  {
    name: "RepoOnboardingValidate",
    description:
      "After the onboarding pull request merges: set the repository's webhook, wait up to a minute for GitHub's ping to be delivered, and keep the result with the first ingest's workflows",
    errors: [403],
  },
);

export function onboardingValidateRoute(
  deps: () => OnboardingValidateDeps | null,
): ServerRoute {
  return {
    method: "POST",
    path: "/api/repos/{owner}/{repo}/onboarding/validate",
    options: OPTIONS,
    handler: (request, h) => serveValidate(deps(), request, h),
  };
}

async function serveValidate(
  deps: OnboardingValidateDeps | null,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  enforceTrue(deps, apiError(503), DB_UNAVAILABLE);
  const repo = `${request.params.owner}/${request.params.repo}`;
  const { ingest } = request.payload as z.infer<typeof ValidateBody>;
  const stored = await deps.validate(repo, ingest);

  await deps.save(repo, stored);

  return h.response(
    validationOf(stored, await deps.lastIngestedAt(repo), deps.now()),
  );
}

/** The deployment's own GitHub App and database, or null without a database. */
export function productionOnboardingValidate(
  getPool: () => Pool | null,
): () => OnboardingValidateDeps | null {
  return () => {
    const pool = getPool();

    return pool ? deployedDeps(pool) : null;
  };
}

function deployedDeps(pool: Pool): OnboardingValidateDeps {
  return {
    now: () => new Date(),
    validate: (repo, ingest) => validateThroughGithub(pool, repo, ingest),
    save: (repo, validation) => saveValidation(pool, repo, validation),
    lastIngestedAt: (repo) => lastIngestedAt(pool, repo),
  };
}

export async function validateThroughGithub(
  pool: Pool,
  repo: string,
  ingest: IngestStart,
): Promise<StoredValidation> {
  const octokit = await actingOctokit(pool, () => getOctokit({ repo }));

  return validateOnboarding(githubChecks(pool, repo, octokit), ingest);
}

function githubChecks(
  pool: Pool,
  repo: string,
  octokit: Octokit,
): OnboardingValidationDeps {
  return {
    host: webhookHost(),
    now: () => new Date(),
    ensureWebhook: async () =>
      ensureLoreWebhook(repo, octokit, await poolForEnsure(pool, repo)),
    pingDelivery: (hookId, since) =>
      pingDeliveryOf(
        deliveriesOf(octokit.rest.repos, repo, hookId),
        since,
        PING_WINDOW,
      ),
  };
}

function deliveriesOf(
  repos: Pick<Octokit["rest"]["repos"], "listWebhookDeliveries">,
  repo: string,
  hookId: number,
): HookDeliveries {
  const [owner, name] = repo.split("/");

  return {
    list: async () =>
      (
        await repos.listWebhookDeliveries({
          owner,
          repo: name,
          hook_id: hookId,
          per_page: 30,
        })
      ).data,
  };
}

function webhookHost(): string {
  const url = process.env.LORE_WEBHOOK_URL ?? "";

  return URL.canParse(url) ? new URL(url).host : "Lore's webhook host";
}

/** Kept under the repository's settings, so the repository status reads it with the row it already loads. */
export async function saveValidation(
  pool: Pool,
  repo: string,
  validation: StoredValidation,
): Promise<void> {
  await pool.query(
    `UPDATE lore.repos SET settings = jsonb_set(COALESCE(settings, '{}'), '{onboarding_validation}', $2::jsonb) WHERE full_name = $1`,
    [repo, JSON.stringify(validation)],
  );
}

async function lastIngestedAt(pool: Pool, repo: string): Promise<Date | null> {
  const { rows } = await pool.query<{ last_ingested_at: Date | null }>(
    `SELECT last_ingested_at FROM lore.repos WHERE full_name = $1`,
    [repo],
  );

  return rows[0]?.last_ingested_at ?? null;
}

/** The onboarding routes, served only where the deployment has a database. */
export function onboardingRoutes(getPool: () => Pool | null): ServerRoute[] {
  return [onboardingValidateRoute(productionOnboardingValidate(getPool))];
}
