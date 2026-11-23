/** POST /api/webhook/github: GitHub's deliveries, verified by HMAC and written to `pipeline.events` deduped on the delivery id. */

import { z } from "zod";
import type { Pool } from "pg";
import type { Lifecycle, ServerRoute } from "@hapi/hapi";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { MAX_SERVER_BODY_BYTES } from "@re-cinq/lore-shared/http/body-limits.js";
import {
  eventsFromGitHubDelivery,
  githubSignature,
} from "@re-cinq/lore-shared/http/github-delivery.js";
import { rawBody } from "@re-cinq/lore-shared/http/raw-body.js";
import { recordWebhookEvent } from "@re-cinq/lore-shared/otel/metrics.js";
import { GITHUB_WEBHOOK_PATH } from "../../http/rate-limit.js";
import { zodResponse } from "../../http/zod-response.js";
import { revokePersonAccess } from "../../../work/auth/person-access.js";
import { eventReporterFor } from "../event-reporter.js";

const CapturedSchema = z.object({
  captured: z.number(),
  events: z.array(z.string()),
});

const RevocationSchema = z.object({
  action: z.string(),
  sender: z.object({ id: z.number() }),
});

// Auth-exempt: GitHub verifies itself via the HMAC signature. The body is read raw because the signature covers its bytes, and GitHub's payloads outgrow the JSON limit of the other routes.
const DELIVERY_OPTIONS = zodResponse(
  { auth: false, payload: { parse: false, maxBytes: MAX_SERVER_BODY_BYTES } },
  CapturedSchema,
  {
    name: "GitHubDeliveryCaptured",
    status: 202,
    description: "The bus events the delivery was mapped to",
    errors: [400, 401],
  },
);

export function githubWebhookRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "POST",
    path: GITHUB_WEBHOOK_PATH,
    options: DELIVERY_OPTIONS,
    handler: captureDelivery(getPool),
  };
}

// Inserts run SEQUENTIALLY so a partial failure is a 5xx the sender redelivers whole; every insert is idempotent on the delivery id, so the redelivery is free.
function captureDelivery(getPool: () => Pool | null): Lifecycle.Method {
  return async (request, h) => {
    const raw = rawBody(request);
    const events = deliveredEvents(request.headers, raw);

    await revokeIfAnnounced(getPool(), request.headers, raw);
    const reporter = eventReporterFor(getPool());

    for (const event of events) {
      await reporter.insert(event);
      recordWebhookEvent(event.eventName);
    }
    const body = {
      captured: events.length,
      events: events.map((event) => event.eventName),
    };

    return h.response(body).code(202);
  };
}

async function revokeIfAnnounced(
  pool: Pool | null,
  headers: Record<string, unknown>,
  raw: string,
): Promise<void> {
  const githubId = revokedAuthorizationOf(headers, raw);

  if (githubId === null) {
    return;
  }
  enforceTrue(pool, apiError(503), "database unavailable");
  await revokePersonAccess(pool, githubId);
}

/** The GitHub id of the person whose `github_app_authorization` revocation this delivery announces, else null (FR-018). Read only after the signature verified. */
export function revokedAuthorizationOf(
  headers: Record<string, unknown>,
  raw: string,
): number | null {
  if (headers["x-github-event"] !== "github_app_authorization") {
    return null;
  }
  const parsed = RevocationSchema.safeParse(safeJson(raw));

  if (!parsed.success || parsed.data.action !== "revoked") {
    return null;
  }
  const { sender } = parsed.data;

  return sender.id;
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function deliveredEvents(headers: Record<string, unknown>, raw: string) {
  const signature = githubSignature(headers);

  enforceTrue(signature, apiError(401), "missing x-hub-signature-256 header");

  return eventsFromGitHubDelivery(headers, raw, signature, {
    webhookSecret: process.env.LORE_WEBHOOK_SECRET,
    service: "lore-api",
  });
}
