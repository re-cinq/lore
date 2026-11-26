import type { Octokit } from "octokit";
import type { Pool } from "pg";
import { ensureRepoSecret } from "./repo-webhook-secret.js";
import { errorMessage } from "@re-cinq/lore-shared";

/** Ensures the repo's GitHub webhook points at the public `/api/events` URL (ADR-044) with the HMAC secret (best-effort, never throws). */

import { ensureRepoWebhook, ensureRepoWebhookWith } from "./webhook-manage.js";
import { REQUIRED_EVENTS } from "./webhook-status.js";

export type WebhookSkipReason =
  | "webhook_host_not_configured"
  | "secret_not_configured"
  | "app_no_webhook_permission"
  | "ensure_failed";

export type EnsureLoreWebhookResult =
  | { ok: true; hookId: number; created: boolean }
  | { ok: false; reason: WebhookSkipReason; detail?: string };

export async function ensureLoreWebhook(
  repo: string,
  octokit?: Octokit,
  pool?: Pool | null,
): Promise<EnsureLoreWebhookResult> {
  try {
    return await ensureWithSecret(repo, octokit, pool);
  } catch (err) {
    return classifyEnsureFailure(err);
  }
}

async function ensureWithSecret(
  repo: string,
  octokit?: Octokit,
  pool?: Pool | null,
): Promise<EnsureLoreWebhookResult> {
  const url = process.env.LORE_WEBHOOK_URL || "";
  const secret = await signingSecretFor(repo, pool);
  const unset = unsetReason(url, secret);

  if (unset) {
    return { ok: false, reason: unset };
  }

  const { hookId, created } = await ensureHook(repo, { url, secret }, octokit);

  return { ok: true, hookId, created };
}

async function signingSecretFor(
  repo: string,
  pool?: Pool | null,
): Promise<string> {
  const key = process.env.LORE_USER_TOKEN_ENCRYPTION_KEY;
  const own = pool && key ? await ensureRepoSecret(pool, repo, key) : null;

  return own ?? (process.env.LORE_WEBHOOK_SECRET || "");
}

function unsetReason(url: string, secret: string): WebhookSkipReason | null {
  if (!url) {
    return "webhook_host_not_configured";
  }

  return secret ? null : "secret_not_configured";
}

function ensureHook(
  repo: string,
  hook: { url: string; secret: string },
  octokit?: Octokit,
) {
  const events = [...REQUIRED_EVENTS];

  return octokit
    ? ensureRepoWebhookWith(octokit, repo, { ...hook, events })
    : ensureRepoWebhook(repo, hook.url, hook.secret, events);
}

function classifyEnsureFailure(err: unknown): EnsureLoreWebhookResult {
  if ((err as { status?: number }).status === 403) {
    return { ok: false, reason: "app_no_webhook_permission" };
  }

  return {
    ok: false,
    reason: "ensure_failed",
    detail: errorMessage(err) || String(err),
  };
}
