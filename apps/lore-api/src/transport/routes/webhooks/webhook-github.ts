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
import { markMovedOnOwnPing } from "../../../work/webhook/repo-webhook-secret.js";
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
      await signingSecrets(getPool(), raw, request.headers),
    );

    await markPingMoved(getPool(), request.headers, raw);
    await revokeIfAnnounced(getPool(), request.headers, raw);
    const reporter = eventReporterFor(getPool());

    for (const event of events) {
      await reporter.insert(event);
      recordWebhookEvent(event.eventName);
    }

    return h.response(capturedBody(events)).code(202);
  };
}

/** A ping signed with the repository's own secret proves GitHub holds it: only then is the repository's webhook marked moved (FR-373). */
async function markPingMoved(
  pool: Pool | null,
  headers: Record<string, unknown>,
  raw: string,
): Promise<void> {
  const named =
    headers["x-github-event"] === "ping" ? namedRepository(raw) : undefined;
  const { own } =
    pool && named ? await ownSecretOf(pool, named) : { own: undefined };

  await markMovedOnOwnPing(pool, own, named?.id, {
    event: headers["x-github-event"],
    signature: githubSignature(headers),
    raw,
  });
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
  changes: z
    .object({
      repository: z
        .object({ name: z.object({ from: z.string() }).optional() })
        .optional(),
    })
    .optional(),
});

interface RepoSecretRow {
  webhook_secret: string | null;
  webhook_moved: boolean | null;
}

interface NamedRepository {
  id: string;
  fullName: string | undefined;
  /** The `owner/name` a rename delivery says the repository had before, which is the row the rename is applied to. */
  renamedFrom: string | undefined;
}

/** The secrets a delivery may be signed with: its repository's own, found by GitHub numeric id (FR-110, FR-115), then LORE_WEBHOOK_SECRET until the repository, or every repository, has moved (FR-374, FR-113). */
async function signingSecrets(
  pool: Pool | null,
  raw: string,
  headers: Record<string, unknown>,
): Promise<string[]> {
  const shared = process.env.LORE_WEBHOOK_SECRET;

  if (!pool) {
    return shared ? [shared] : [];
  }
  const { row, own } = await ownSecretOf(pool, namedRepository(raw));
  const sharedOpen = await sharedStillAccepted(pool, shared, row);
  const ownAccepted = speaksForNoRepository(headers) ? undefined : own;

  return [ownAccepted, sharedOpen ? shared : undefined].filter(
    (secret): secret is string => Boolean(secret),
  );
}

/** Events about a person or the App, not a repository. A repository's own secret never signs one: a body that merely names a repository would otherwise let that repository's secret revoke anyone's access. */
const APP_LEVEL_EVENTS = new Set(["github_app_authorization", "installation"]);

function speaksForNoRepository(headers: Record<string, unknown>): boolean {
  return APP_LEVEL_EVENTS.has(String(headers["x-github-event"]));
}

/** The repository a delivery names: GitHub's numeric id and its full name. */
function namedRepository(raw: string): NamedRepository | undefined {
  const parsed = RepositoryIdSchema.safeParse(safeJson(raw));

  if (!parsed.success) {
    return undefined;
  }
  const { repository, changes } = parsed.data;

  return {
    id: String(repository.id),
    fullName: repository.full_name,
    renamedFrom: renameSourceOf(repository.full_name, changes?.repository),
  };
}

function renameSourceOf(
  fullName: string | undefined,
  renamed: { name?: { from: string } } | undefined,
): string | undefined {
  const previousName = renamed?.name?.from;

  if (!fullName || !previousName) {
    return undefined;
  }
  const [owner] = fullName.split("/");

  return `${owner}/${previousName}`;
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
  if (!named) {
    return { row: undefined, own: undefined };
  }
  const row = await repoSecretRow(pool, named.id);

  if (!row || (await actsOnAnotherName(pool, named))) {
    return { row, own: undefined };
  }

  return { row, own: ownSecret(row) };
}

/** Whether the delivery acts, by name, on anything but the repository its id names. */
async function actsOnAnotherName(
  pool: Pool,
  named: NamedRepository,
): Promise<boolean> {
  return (
    (await renamesAnotherName(pool, named)) || namesAnotherRepo(pool, named)
  );
}

/** Whether a rename delivery's previous name is anything but the name stored for its id. A rename repoints plans, mirrors and links by that name, also where no repository row carries it, so only the repository's own stored name may be renamed with its secret. */
async function renamesAnotherName(
  pool: Pool,
  named: NamedRepository,
): Promise<boolean> {
  const { renamedFrom } = named;

  if (renamedFrom === undefined) {
    return false;
  }
  const result = await pool.query<{ full_name: string }>(
    "SELECT full_name FROM lore.repos WHERE github_id = $1 LIMIT 1",
    [named.id],
  );
  const [stored] = result.rows.map((repo) => repo.full_name.toLowerCase());

  return stored !== renamedFrom.toLowerCase();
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

/** Whether a name the delivery acts on, its full_name or the name a rename says it had before, belongs to a different onboarded repository than its id: events are attributed, and a rename is applied, by name, so that id's secret must not speak for it. GitHub's names ignore letter case, so the comparison does too. */
async function namesAnotherRepo(
  pool: Pool,
  named: NamedRepository,
): Promise<boolean> {
  const names = [named.fullName, named.renamedFrom].flatMap((name) =>
    name ? [name.toLowerCase()] : [],
  );

  if (names.length === 0) {
    return false;
  }
  const result = await pool.query<{ github_id: string; full_name: string }>(
    "SELECT github_id, full_name FROM lore.repos",
  );

  return result.rows.some(
    (repo) =>
      names.includes(repo.full_name.toLowerCase()) &&
      String(repo.github_id) !== named.id,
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
