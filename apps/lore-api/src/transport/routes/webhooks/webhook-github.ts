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
import { verifyGitHubSignature } from "@re-cinq/lore-shared/http/github-signature.js";
import { rawBody } from "@re-cinq/lore-shared/http/raw-body.js";
import { recordWebhookEvent } from "@re-cinq/lore-shared/otel/metrics.js";
import { GITHUB_WEBHOOK_PATH } from "../../http/rate-limit.js";
import { zodResponse } from "../../http/zod-response.js";
import { revokePersonAccess } from "../../../work/auth/person-access.js";
import { openSecret } from "../../../outbound/secret-cipher.js";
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
    const events = deliveredEvents(
      request.headers,
      raw,
      await signingSecrets(getPool(), raw),
    );

    await revokeIfAnnounced(getPool(), request.headers, raw);
    const reporter = eventReporterFor(getPool());

    for (const event of events) {
      await reporter.insert(event);
      recordWebhookEvent(event.eventName);
    }

    return h.response(capturedBody(events)).code(202);
  };
}

function capturedBody(events: { eventName: string }[]) {
  return {
    captured: events.length,
    events: events.map((event) => event.eventName),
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

const RepositoryIdSchema = z.object({
  repository: z.object({
    id: z.union([z.number(), z.string()]),
    full_name: z.string().optional(),
  }),
});

interface RepoSecretRow {
  webhook_secret: string | null;
  webhook_moved: boolean | null;
}

interface NamedRepository {
  id: string;
  fullName: string | undefined;
}

/** The secrets a delivery may be signed with: its repository's own, found by GitHub numeric id (FR-110, FR-115), then LORE_WEBHOOK_SECRET until the repository, or every repository, has moved (FR-374, FR-113). */
async function signingSecrets(
  pool: Pool | null,
  raw: string,
): Promise<string[]> {
  const shared = process.env.LORE_WEBHOOK_SECRET;

  if (!pool) {
    return shared ? [shared] : [];
  }
  const { row, own } = await ownSecretOf(pool, namedRepository(raw));
  const sharedOpen = await sharedStillAccepted(pool, shared, row);

  return [own, sharedOpen ? shared : undefined].filter(
    (secret): secret is string => Boolean(secret),
  );
}

/** The repository a delivery names: GitHub's numeric id and its full name. */
function namedRepository(raw: string): NamedRepository | undefined {
  const parsed = RepositoryIdSchema.safeParse(safeJson(raw));

  if (!parsed.success) {
    return undefined;
  }
  const { repository } = parsed.data;

  return { id: String(repository.id), fullName: repository.full_name };
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function ownSecretOf(
  pool: Pool,
  named: NamedRepository | undefined,
): Promise<{ row: RepoSecretRow | undefined; own: string | undefined }> {
  const row = named ? await repoSecretRow(pool, named.id) : undefined;
  const forged = named && row ? await namesAnotherRepo(pool, named) : false;

  return { row, own: row && !forged ? ownSecret(row) : undefined };
}

async function repoSecretRow(
  pool: Pool,
  githubId: string,
): Promise<RepoSecretRow | undefined> {
  const result = await pool.query<RepoSecretRow>(
    "SELECT webhook_secret, webhook_moved FROM lore.repos WHERE github_id = $1 LIMIT 1",
    [githubId],
  );

  return result.rows[0];
}

/** Whether the delivery's full_name belongs to a different onboarded repository than its id: events are attributed by full_name, so that id's secret must not speak for it. */
async function namesAnotherRepo(
  pool: Pool,
  named: NamedRepository,
): Promise<boolean> {
  if (!named.fullName) {
    return false;
  }
  const result = await pool.query<{ github_id: string; full_name: string }>(
    "SELECT github_id, full_name FROM lore.repos",
  );

  return result.rows.some(
    (repo) =>
      repo.full_name === named.fullName && String(repo.github_id) !== named.id,
  );
}

function ownSecret(row: RepoSecretRow): string | undefined {
  const key = process.env.LORE_USER_TOKEN_ENCRYPTION_KEY;

  if (!row.webhook_secret || !key) {
    return undefined;
  }

  try {
    return openSecret(row.webhook_secret, key, "webhook secret");
  } catch {
    return undefined;
  }
}

async function sharedStillAccepted(
  pool: Pool,
  shared: string | undefined,
  row: RepoSecretRow | undefined,
): Promise<boolean> {
  if (!shared || row?.webhook_moved) {
    return false;
  }

  return !(await everyRepoMoved(pool));
}

async function everyRepoMoved(pool: Pool): Promise<boolean> {
  const result = await pool.query<{ total: number; pending: number }>(
    "SELECT count(*)::int AS total, count(*) FILTER (WHERE NOT webhook_moved)::int AS pending FROM lore.repos",
  );
  const counts = result.rows[0];

  return (
    Boolean(counts) && Number(counts.total) > 0 && Number(counts.pending) === 0
  );
}

function deliveredEvents(
  headers: Record<string, unknown>,
  raw: string,
  secrets: string[],
) {
  const signature = githubSignature(headers);

  enforceTrue(signature, apiError(401), "missing x-hub-signature-256 header");

  // A shared secret that is set but no longer accepted is a refusal, not a missing configuration.
  enforceTrue(
    secrets.length > 0 || !process.env.LORE_WEBHOOK_SECRET,
    apiError(401),
    "signature verification failed — no webhook secret is accepted for this delivery",
  );

  const accepted = secrets.find((secret) =>
    verifyGitHubSignature(secret, signature, raw),
  );

  return eventsFromGitHubDelivery(headers, raw, signature, {
    webhookSecret: accepted ?? secrets[0],
    service: "lore-api",
  });
}
