/** POST /api/webhook/github-app: the GitHub App's own deliveries, verified against the App's webhook secrets (never a repository's) before the body is read (FR-019, FR-024, FR-020). */

import { z } from "zod";
import type { Pool } from "pg";
import type { Lifecycle, ServerRoute } from "@hapi/hapi";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { MAX_SERVER_BODY_BYTES } from "@re-cinq/lore-shared/http/body-limits.js";
import { githubSignature } from "@re-cinq/lore-shared/http/github-delivery.js";
import { verifyGitHubSignature } from "@re-cinq/lore-shared/http/github-signature.js";
import { rawBody } from "@re-cinq/lore-shared/http/raw-body.js";
import { recordRevocationFailure } from "@re-cinq/lore-shared/otel/metrics.js";
import { zodResponse } from "../../http/zod-response.js";
import { revokePersonAccess } from "../../../work/auth/person-access.js";
import { PgGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-pg.js";
import { revokedAuthorizationOf } from "./webhook-github.js";

export const GITHUB_APP_WEBHOOK_PATH = "/api/webhook/github-app";

const AcceptedSchema = z.object({ revoked: z.boolean() });

const OPTIONS = zodResponse(
  { auth: false, payload: { parse: false, maxBytes: MAX_SERVER_BODY_BYTES } },
  AcceptedSchema,
  {
    name: "GitHubAppDeliveryAccepted",
    status: 202,
    description: "Whether the delivery revoked a person's access",
    errors: [401],
  },
);

export function githubAppWebhookRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "POST",
    path: GITHUB_APP_WEBHOOK_PATH,
    options: OPTIONS,
    handler: handleDelivery(getPool),
  };
}

function handleDelivery(getPool: () => Pool | null): Lifecycle.Method {
  return async (request, h) => {
    const raw = rawBody(request);

    verifyAppSignature(request.headers, raw);
    const githubId = revokedAuthorizationOf(request.headers, raw);

    if (request.headers["x-github-event"] === "installation") {
      await syncInstallation(getPool(), raw);
    }

    if (githubId !== null) {
      const pool = getPool();

      await revokeOrCount(pool, githubId);
    }

    return h.response({ revoked: githubId !== null }).code(202);
  };
}

const InstallationEventSchema = z.object({
  action: z.string(),
  installation: z.object({
    id: z.union([z.number(), z.string()]),
    account: z.object({
      login: z.string(),
      type: z.enum(["Organization", "User"]),
    }),
    repository_selection: z.enum(["all", "selected"]).default("all"),
    suspended_at: z.string().nullable().optional(),
  }),
});

type InstallationEvent = z.infer<typeof InstallationEventSchema>;
type InstallationPayload = InstallationEvent["installation"];

const INSTALLATION_ACTIONS = new Set([
  "created",
  "new_permissions_accepted",
  "suspend",
  "unsuspend",
]);

/** Apply an `installation` lifecycle delivery to lore.github_installations; accounts outside the allowlist are ignored. */
async function syncInstallation(pool: Pool | null, raw: string): Promise<void> {
  const parsed = InstallationEventSchema.safeParse(parseJson(raw));

  if (!parsed.success || !isAllowedInstallation(parsed.data.installation)) {
    return;
  }
  enforceTrue(pool, apiError(503), "database unavailable");
  await applyInstallationEvent(new PgGithubInstallations(pool), parsed.data);
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isAllowedInstallation(installation: InstallationPayload): boolean {
  const { login } = installation.account;

  return allowedOrgs().includes(login.toLowerCase());
}

/** The operator's allowlist: GITHUB_ORGS, falling back to the single GITHUB_ORG; logins compare case-insensitively. */
function allowedOrgs(): string[] {
  const raw = process.env.GITHUB_ORGS || process.env.GITHUB_ORG || "";

  return raw
    .split(",")
    .map((login) => login.trim().toLowerCase())
    .filter(Boolean);
}

async function applyInstallationEvent(
  repository: PgGithubInstallations,
  { action, installation }: InstallationEvent,
): Promise<void> {
  const installationId = String(installation.id);

  if (action === "deleted") {
    await repository.remove(installationId);

    return;
  }

  if (!INSTALLATION_ACTIONS.has(action)) {
    return;
  }
  await repository.upsert(toInstallationUpsert(action, installation));
}

function toInstallationUpsert(
  action: string,
  installation: InstallationPayload,
) {
  const { login, type } = installation.account;

  return {
    installationId: String(installation.id),
    accountLogin: login,
    accountType: type,
    repositorySelection: installation.repository_selection,
    suspendedAt: resolveSuspendedAt(action, installation.suspended_at),
  };
}

function resolveSuspendedAt(
  action: string,
  suspendedAt: string | null | undefined,
): Date | null {
  if (action === "suspend") {
    return new Date(suspendedAt ?? Date.now());
  }

  if (action === "unsuspend" || !suspendedAt) {
    return null;
  }

  return new Date(suspendedAt);
}

async function revokeOrCount(
  pool: Pool | null,
  githubId: number,
): Promise<void> {
  try {
    enforceTrue(pool, apiError(503), "database unavailable");
    await revokePersonAccess(pool, githubId);
  } catch (error) {
    recordRevocationFailure();
    throw error;
  }
}

// Either the current or the previous secret verifies, so a rotation drops no delivery (FR-020).
function verifyAppSignature(
  headers: Record<string, unknown>,
  raw: string,
): void {
  const secrets = configuredSecrets();
  const signature = githubSignature(headers);

  enforceTrue(
    secrets.length > 0,
    apiError(503),
    "GITHUB_APP_WEBHOOK_SECRET not configured",
  );
  enforceTrue(signature, apiError(401), "missing x-hub-signature-256 header");
  enforceTrue(
    secrets.some((secret) => verifyGitHubSignature(secret, signature, raw)),
    apiError(401),
    "signature verification failed",
  );
}

function configuredSecrets(): string[] {
  return [
    process.env.GITHUB_APP_WEBHOOK_SECRET,
    process.env.GITHUB_APP_WEBHOOK_SECRET_PREVIOUS,
  ].filter((secret): secret is string => Boolean(secret));
}
