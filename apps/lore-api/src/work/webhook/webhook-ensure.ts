import type { Octokit } from "octokit";
import type { Pool } from "pg";
import { ensureRepoSecret } from "./repo-webhook-secret.js";
import { errorMessage } from "@re-cinq/lore-shared";

/** Ensures the repo's GitHub webhook points at the public `/api/events` URL (ADR-044) with the HMAC secret (best-effort, never throws). */

import { ensureRepoWebhook, ensureRepoWebhookWith } from "./webhook-manage.js";
import {
  REQUIRED_EVENTS,
  hookUrlProblem,
} from "@re-cinq/lore-shared/webhook-status.js";

export type WebhookSkipReason =
  | "webhook_host_not_configured"
  | "webhook_host_not_public"
  | "secret_not_configured"
  | "app_no_webhook_permission"
  | "ensure_failed";

export type EnsureLoreWebhookResult =
  | { ok: true; hookId: number; created: boolean }
  | { ok: false; reason: WebhookSkipReason; detail?: string };

/** `repo` is the name GitHub is called on. `storedAs` is the name the repository's row holds, whose own secret signs the hook: left out, the same name (#4341: a renamed repository is asked for under its new name while its row holds the old one). */
export async function ensureLoreWebhook(
  repo: string,
  octokit?: Octokit,
  pool?: Pool | null,
  storedAs: string = repo,
): Promise<EnsureLoreWebhookResult> {
  try {
    return await ensureWithSecret({ repo, storedAs }, octokit, pool);
  } catch (err) {
    return classifyEnsureFailure(err);
  }
}

/** The webhook of an onboarding (#4341): signed with the repository's own secret or not set at all. It never falls back to the shared `LORE_WEBHOOK_SECRET`, and makes no GitHub call when the deployment has no encryption key, the repository has no row, or its secret cannot be read. Never throws. */
export async function ensureOwnSecretWebhook(
  repo: string,
  octokit: Octokit | undefined,
  pool: Pool,
  storedAs: string = repo,
): Promise<EnsureLoreWebhookResult> {
  try {
    const url = process.env.LORE_WEBHOOK_URL || "";
    const urlProblem = hookUrlProblem(url);

    if (urlProblem) {
      return { ok: false, reason: urlProblem };
    }
    const own = await ownSecretOf(storedAs, pool);

    return typeof own === "string"
      ? { ok: true, ...(await ensureHook(repo, { url, secret: own }, octokit)) }
      : own;
  } catch (err) {
    return classifyEnsureFailure(err);
  }
}

type NoOwnSecret = Extract<EnsureLoreWebhookResult, { ok: false }>;

async function ownSecretOf(
  repo: string,
  pool: Pool,
): Promise<string | NoOwnSecret> {
  const key = process.env.LORE_USER_TOKEN_ENCRYPTION_KEY;

  if (!key) {
    return noOwnSecret(
      repo,
      "this deployment has no LORE_USER_TOKEN_ENCRYPTION_KEY to seal the repository's own secret with",
    );
  }

  return (
    (await ensureRepoSecret(pool, repo, key)) ??
    noOwnSecret(repo, "it has no row to keep a secret of its own in")
  );
}

function noOwnSecret(repo: string, why: string): NoOwnSecret {
  return {
    ok: false,
    reason: "secret_not_configured",
    detail: `${repo} got no webhook: ${why}`,
  };
}

async function ensureWithSecret(
  { repo, storedAs }: { repo: string; storedAs: string },
  octokit?: Octokit,
  pool?: Pool | null,
): Promise<EnsureLoreWebhookResult> {
  const url = process.env.LORE_WEBHOOK_URL || "";
  const urlProblem = hookUrlProblem(url);

  if (urlProblem) {
    return { ok: false, reason: urlProblem };
  }

  const secret = await signingSecretFor(storedAs, pool);

  if (!secret) {
    return { ok: false, reason: "secret_not_configured" };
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
