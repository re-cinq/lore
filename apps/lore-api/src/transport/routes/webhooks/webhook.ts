import { z } from "zod";
import type { Pool } from "pg";
import { errorMessage } from "@re-cinq/lore-shared";
// Webhook routes: GET/POST for read/admin with graceful degradation.

import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { listRepoWebhooks } from "../../../work/webhook/webhook-manage.js";
import {
  ensureLoreWebhook,
  type EnsureLoreWebhookResult,
  type WebhookSkipReason,
} from "../../../work/webhook/webhook-ensure.js";
import { hasStoredSecret } from "../../../work/webhook/repo-webhook-secret.js";
import { repositoryMovesOn } from "../../../work/repo/repository-moves.js";
import { classifyWebhook } from "@re-cinq/lore-shared/webhook-status.js";
import { projectFor } from "../../../outbound/project-boot.js";
import { zodResponse } from "../../http/zod-response.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { actingEnv } from "../../http/acting-env.js";
import { buildOctokit } from "@re-cinq/lore-shared/project/lib/platform-github-auth.js";
import type { Octokit } from "octokit";
import { repoLevel } from "../../http/repo-guard.js";
import { onboardingWebhookRoute } from "./onboarding-webhook.js";

const repoOf = (request: { params: Record<string, string> }) =>
  `${request.params.owner}/${request.params.repo}`;

// Webhook status with graceful degradation: state "unknown" + REASON avoids no-permission confusion.
const WebhookStatusSchema = z.object({
  state: z.string(),
  canonicalUrl: z.string(),
  hookId: z.number().optional(),
  url: z.string().nullable().optional(),
  events: z.array(z.string()).optional(),
  active: z.boolean().optional(),
  lastCode: z.number().nullable().optional(),
  reason: z.string().optional(),
});

/** A repository's own hook on GitHub: its state, its repair, and its creation by an onboarding run. */
export function repoWebhookRoutes(
  getPool: () => Pool | null = () => null,
): ServerRoute[] {
  return [
    webhookStatusRoute(),
    webhookEnsureRoute(getPool),
    onboardingWebhookRoute(getPool),
  ];
}

export function webhookStatusRoute(): ServerRoute {
  return {
    method: "GET",
    path: "/api/repos/{owner}/{repo}/webhook",
    options: zodResponse(
      { ...bearerScope("read"), ...repoLevel("read") },
      WebhookStatusSchema,
      {
        name: "RepoWebhookStatus",
        description: "Whether the repo's webhook points at this platform",
      },
    ),
    handler: (request, h) => serveWebhookStatus(request, h),
  };
}

const ENSURE_SKIP_STATUS: Partial<
  Record<WebhookSkipReason, { status: number; error: string }>
> = {
  webhook_host_not_configured: {
    status: 503,
    error: "LORE_WEBHOOK_URL not configured",
  },
  webhook_host_not_public: {
    status: 503,
    error: "LORE_WEBHOOK_URL is not a URL GitHub can reach",
  },
  secret_not_configured: {
    status: 503,
    error: "LORE_WEBHOOK_SECRET not configured",
  },
  app_no_webhook_permission: {
    status: 403,
    error: "GitHub App lacks the Webhooks (read & write) permission",
  },
};

const ENSURE_OPTIONS = { ...bearerScope("write"), ...repoLevel("admin") };
const ENSURE_DOC = {
  name: "RepoWebhookEnsured",
  description: "The webhook's state after ensuring it",
};

export function webhookEnsureRoute(
  getPool: () => Pool | null = () => null,
): ServerRoute {
  return {
    method: "POST",
    path: "/api/repos/{owner}/{repo}/webhook/ensure",
    options: zodResponse(ENSURE_OPTIONS, WebhookStatusSchema, ENSURE_DOC),
    handler: (request, h) => serveWebhookEnsure(getPool, request, h),
  };
}

async function serveWebhookEnsure(
  getPool: () => Pool | null,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const repo = repoOf(request);
  const octokit = await actingOctokit(request);
  // Shared with onboarding: ensureLoreWebhook reads LORE_WEBHOOK_URL and the repo's own sealed secret.
  const result = await ensureLoreWebhook(
    repo,
    octokit,
    await poolForEnsure(getPool(), repo),
  );

  if (!result.ok) {
    return ensureSkipResponse(h, result);
  }

  return freshWebhookStatus(h, repo, octokit);
}

/** While repository moves are off, a repository with no secret of its own is ensured with the shared one and stores nothing (FR-242). */
export async function poolForEnsure(
  pool: Pool | null,
  repo: string,
): Promise<Pool | null> {
  if (!pool || repositoryMovesOn(process.env)) {
    return pool;
  }

  return (await hasStoredSecret(pool, repo)) ? pool : null;
}

/** Whether the repository's hook points at this deployment; a hook that cannot be judged is `unknown` with its reason, never an error. */
async function serveWebhookStatus(
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const project = await projectFor(repoOf(request));

  return h.response(await project.webhook.status(canonicalUrl()));
}

// A named skip reason maps to its status; any other (e.g. `ensure_failed`) falls back to 500 + detail.
function ensureSkipResponse(
  h: ResponseToolkit,
  result: Extract<EnsureLoreWebhookResult, { ok: false }>,
) {
  const mapped = ENSURE_SKIP_STATUS[result.reason];

  if (mapped) {
    return h.response({ error: mapped.error }).code(mapped.status);
  }

  return h
    .response({ error: result.detail || "webhook ensure failed" })
    .code(500);
}

async function freshWebhookStatus(
  h: ResponseToolkit,
  repo: string,
  octokit?: Octokit,
) {
  try {
    return h.response(
      classifyWebhook(await listRepoWebhooks(repo, octokit), canonicalUrl()),
    );
  } catch (err) {
    return h.response({ error: errorMessage(err) || String(err) }).code(500);
  }
}

function canonicalUrl(): string {
  return process.env.LORE_WEBHOOK_URL || "";
}

/** The signed-in person's client, so the hook is theirs to change (FR-291); undefined for any other caller, leaving the App to act. */
async function actingOctokit(request: Request): Promise<Octokit | undefined> {
  const env = await actingEnv(request);

  return env && buildOctokit(env, { throttle: { enabled: false } });
}
