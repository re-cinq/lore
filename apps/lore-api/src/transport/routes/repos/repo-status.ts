import {
  errorMessage,
  validationOf,
  type StoredValidation,
} from "@re-cinq/lore-shared";
import { PgWebhookActivity } from "@re-cinq/lore-shared/project/events/webhook-activity-pg.js";
import type { Pool } from "pg";
import type {
  Request,
  ResponseObject,
  ResponseToolkit,
  ServerRoute,
} from "@hapi/hapi";
import { z } from "zod";
import { zodResponse } from "../../http/zod-response.js";
import { bearerScope } from "../../http/bearer-scope.js";
import { repoLevel } from "../../http/repo-guard.js";
import { zodValidate } from "../../http/zod-validate.js";
import { repoFullName } from "../common-schemas.js";
import { OnboardingValidationSchema } from "../onboarding/onboarding-validate.js";

const RepoStatusQuery = z.object({ repo: repoFullName.optional() });

type RepoStatusQuery = z.infer<typeof RepoStatusQuery>;

/** The statusline's read: onboarding state plus what the repo is doing now. */
const RepoStatusSchema = z.object({
  onboarded: z.boolean(),
  repo: z.string().optional(),
  running: z.number().optional(),
  pr_ready: z.number().optional(),
  memories: z.number().optional(),
  auto_review: z.boolean().optional(),
  last_ingested_at: z.string().nullable().optional(),
  /** True when the last ingest is older than seven days. */
  stale: z.boolean().optional(),
  /** The newest webhook GitHub delivered for the repository, or null: no webhook ever arrived. */
  last_webhook_at: z.string().nullable().optional(),
  /** The check after the onboarding pull request merged: webhook, GitHub's round trip, first ingest stored; null before one ran. */
  onboarding_validation: OnboardingValidationSchema.nullable().optional(),
  error: z.string().optional(),
});

const STALE_AFTER_MS = 7 * 86400000;
const TASKS_RUNNING = `SELECT count(*) as c FROM pipeline.tasks WHERE target_repo = $1 AND status = 'running'`;
const TASKS_PR_READY = `SELECT count(*) as c FROM pipeline.tasks WHERE target_repo = $1 AND status IN ('pr-created', 'review')`;
const MEMORIES_ACTIVE = `SELECT count(*) as c FROM memory.memories WHERE is_deleted = false`;

export function repoStatusRoute(getPool: () => Pool | null): ServerRoute {
  return {
    method: "GET",
    path: "/api/repo-status",
    options: zodResponse(
      {
        ...bearerScope("read"),
        ...repoLevel("read", { from: "query", name: "repo" }),
        validate: { query: zodValidate(RepoStatusQuery) },
      },
      RepoStatusSchema,
      {
        name: "RepoStatus",
        description: "Onboarding state and current activity for a repo",
      },
    ),
    handler: (request, h) => serveRepoStatus(getPool, request, h),
  };
}

async function serveRepoStatus(
  getPool: () => Pool | null,
  request: Request,
  h: ResponseToolkit,
): Promise<ResponseObject> {
  const pool = getPool();
  const { repo } = request.query as RepoStatusQuery;

  if (!repo || !pool) {
    return h.response({ onboarded: false });
  }

  try {
    return h.response(await repoStatusBody(pool, repo));
  } catch (err) {
    console.error("[repo-status] Error:", errorMessage(err));

    return h.response({ onboarded: false, error: errorMessage(err) });
  }
}

/** The status document for one repo — an absent row reads as "not onboarded", not as an error. */
async function repoStatusBody(pool: Pool, repo: string) {
  const { rows } = await pool.query(
    `SELECT settings, last_ingested_at FROM lore.repos WHERE full_name = $1`,
    [repo],
  );

  if (rows.length === 0) {
    return { onboarded: false, repo };
  }

  return onboardedStatus(pool, repo, rows[0]);
}

/** Onboarding state and current activity, including `last_ingested_at` and the staleness flag — the read that tells an agent its context may be out of date. */
/** An onboarded repo's status. `stale` is computed here rather than left to the caller: every reader would otherwise pick its own threshold, and this flag is what an agent uses to decide whether to trust the context it just assembled. */
async function onboardedStatus(
  pool: Pool,
  repo: string,
  row: Parameters<typeof parseRepoRow>[0],
) {
  const { settings, lastIngested } = parseRepoRow(row);

  return {
    onboarded: true,
    repo,
    ...(await repoActivity(pool, repo)),
    auto_review: settings.auto_review === true,
    last_ingested_at: lastIngested,
    stale: isStale(lastIngested),
    onboarding_validation: onboardingValidation(
      settings.onboarding_validation,
      lastIngested,
    ),
  };
}

interface RepoStatusSettings {
  auto_review?: boolean;
  onboarding_validation?: StoredValidation;
}

/** Its ingestion check is judged now, from the repository's last ingest: the stored check only says what was started. */
function onboardingValidation(
  stored: StoredValidation | undefined,
  lastIngested: string | null,
) {
  return stored
    ? validationOf(
        stored,
        lastIngested ? new Date(lastIngested) : null,
        new Date(),
      )
    : null;
}

function parseRepoRow(row: {
  settings: RepoStatusSettings | null;
  last_ingested_at: string | null;
}): { settings: RepoStatusSettings; lastIngested: string | null } {
  return {
    settings: row.settings || {},
    lastIngested: row.last_ingested_at || null,
  };
}

async function repoActivity(pool: Pool, repo: string) {
  const [running, prReady, memories, lastWebhook] = await Promise.all([
    countRows(pool, TASKS_RUNNING, [repo]),
    countRows(pool, TASKS_PR_READY, [repo]),
    countRows(pool, MEMORIES_ACTIVE, []),
    new PgWebhookActivity(pool).lastGithubEventAt(repo),
  ]);

  return {
    running,
    pr_ready: prReady,
    memories,
    last_webhook_at: lastWebhook?.toISOString() ?? null,
  };
}

async function countRows(pool: Pool, sql: string, params: string[]) {
  return rowCount(await pool.query(sql, params));
}

function rowCount(result: { rows: Array<{ c?: string | number }> }): number {
  const { rows } = result;

  return Number(rows[0]?.c ?? 0);
}

function isStale(lastIngested: string | null): boolean {
  if (!lastIngested) {
    return true;
  }

  return Date.now() - new Date(lastIngested).getTime() > STALE_AFTER_MS;
}
