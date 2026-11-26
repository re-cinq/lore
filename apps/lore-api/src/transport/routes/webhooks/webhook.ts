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
import { classifyWebhook } from "../../../work/webhook/webhook-status.js";
import { zodResponse } from "../../http/zod-response.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { actingEnv } from "../../http/acting-env.js";
import { buildOctokit } from "@re-cinq/lore-shared/project/lib/platform-github-auth.js";
import type { Octokit } from "octokit";
import { repoLevel } from "../../http/repo-guard.js";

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

/** No configured host is reported as unknown rather than as an error: the deployment is simply not wired for webhooks yet. */
const HOST_NOT_CONFIGURED = {
  state: "unknown",
  canonicalUrl: "",
  reason: "webhook_host_not_configured",
};

/** A repository's own hook on GitHub: its state and its repair. */
export function repoWebhookRoutes(
  getPool: () => Pool | null = () => null,
): ServerRoute[] {
  return [webhookStatusRoute(), webhookEnsureRoute(getPool)];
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
async function poolForEnsure(
  pool: Pool | null,
  repo: string,
): Promise<Pool | null> {
  if (!pool || repositoryMovesOn(process.env)) {
    return pool;
  }

  return (await hasStoredSecret(pool, repo)) ? pool : null;
}

/** Whether this deployment's webhook plumbing is configured, without revealing the secret it would verify against. */
async function serveWebhookStatus(
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const url = canonicalUrl();

  if (!url) {
    return h.response(HOST_NOT_CONFIGURED);
  }

  try {
    return h.response(
      classifyWebhook(await listRepoWebhooks(repoOf(request)), url),
    );
  } catch (err) {
    return h.response(webhookReadFailure(err, url));
  }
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

// 403 = App lacks Webhooks permission; surface as unknown for graceful UI fallback.
function webhookReadFailure(err: unknown, url: string) {
  const reason =
    (err as { status?: number }).status === 403
      ? "app_no_webhook_permission"
      : "read_failed";

  return { state: "unknown", canonicalUrl: url, reason };
}

function canonicalUrl(): string {
  return process.env.LORE_WEBHOOK_URL || "";
}

/** The signed-in person's client, so the hook is theirs to change (FR-291); undefined for any other caller, leaving the App to act. */
async function actingOctokit(request: Request): Promise<Octokit | undefined> {
  const env = await actingEnv(request);

  return env && buildOctokit(env, { throttle: { enabled: false } });
}
