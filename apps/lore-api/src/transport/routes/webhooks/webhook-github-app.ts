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

    if (githubId !== null) {
      const pool = getPool();

      await revokeOrCount(pool, githubId);
    }

    return h.response({ revoked: githubId !== null }).code(202);
  };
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
