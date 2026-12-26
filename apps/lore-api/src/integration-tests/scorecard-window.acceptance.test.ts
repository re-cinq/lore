import type { Server } from "@hapi/hapi";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setPipelinePool } from "@re-cinq/lore-server-core/features/pipeline/pipeline.js";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { buildServer } from "../app/build-server.js";
import { mintApiToken } from "../work/tokens/mint-token.js";
import { restoreEnv } from "./restore-env.js";

const READABLE_REPO = "acme/scorecard-window-visible";
const UNREADABLE_REPO = "other/scorecard-window-secret";
const CREATED_BY = "scorecard-window-integration-test";

interface SeededTask {
  repo: string;
  status: string;
  ageDays: number;
}

const SEEDED_TASKS: SeededTask[] = [
  { repo: READABLE_REPO, status: "merged", ageDays: 29 },
  { repo: READABLE_REPO, status: "pending", ageDays: 0 },
  { repo: READABLE_REPO, status: "merged", ageDays: 31 },
  { repo: UNREADABLE_REPO, status: "merged", ageDays: 1 },
];

describe("PDLC Scorecard 30-day window on stored tasks", () => {
  restoreEnv();

  let pool: pg.Pool;
  let server: Server;
  let viewerToken = "";
  let viewerTokenId = "";

  beforeAll(async () => {
    process.env.LORE_INGEST_TOKEN = "scorecard-window-service-token";
    delete process.env.GITHUB_ORG;
    delete process.env.FLOOR_API_URL;
    pool = openPool();
    setPool(pool);
    setPipelinePool(pool);
    await deleteSeededRows(pool, []);
    await Promise.all(SEEDED_TASKS.map((task) => insertTask(pool, task)));
    ({ token: viewerToken, id: viewerTokenId } = await mintViewerSession(pool));
    server = buildServer(() => pool, 0);
  }, 30_000);

  afterAll(async () => {
    await deleteSeededRows(pool, [viewerTokenId]);
    setPipelinePool(null as never);
    setPool(null as never);
    await pool.end();
  }, 30_000);

  it.extend({
    spec: [
      "specs/pdlc-scorecard/spec.md#FR-001",
      "specs/pdlc-scorecard/spec.md#FR-028",
    ],
  })(
    "counts 2 tasks and 1 merged for a viewer of one repository when a 31-day-old task and another repository's task are stored",
    async () => {
      const reply = await server.inject({
        method: "GET",
        url: "/api/analytics/scorecard",
        headers: { authorization: `Bearer ${viewerToken}` },
      });

      expect({
        status: reply.statusCode,
        body: JSON.parse(reply.payload),
      }).toMatchObject({
        status: 200,
        body: { window_days: 30, items: { total: 2, merged: 1 } },
      });
    },
  );
});

function openPool(): pg.Pool {
  return new pg.Pool({
    host: process.env.LORE_DB_HOST || "localhost",
    port: parseInt(process.env.LORE_DB_PORT || "5432"),
    database: process.env.LORE_DB_NAME || "lore",
    user: process.env.LORE_DB_USER || "lore",
    password: process.env.LORE_DB_PASSWORD || "test",
  });
}

async function insertTask(pool: pg.Pool, task: SeededTask): Promise<void> {
  await pool.query(
    `INSERT INTO pipeline.tasks
       (description, task_type, status, target_repo, created_by, created_at)
     VALUES ($1, 'implementation-loop', $2, $3, $4, now() - make_interval(days => $5))`,
    [`Task for ${task.repo}`, task.status, task.repo, CREATED_BY, task.ageDays],
  );
}

async function mintViewerSession(
  pool: pg.Pool,
): Promise<{ token: string; id: string }> {
  const minted = await mintApiToken(pool, {
    name: "scorecard-window-viewer-session",
    scopes: ["read"],
    createdBy: "ben",
    expiresAt: null,
    kind: "user",
    user: {
      login: "ben",
      displayName: "Ben",
      avatarUrl: "",
      repos: [READABLE_REPO],
      githubId: 990819,
    },
  });

  await pool.query(
    `UPDATE pipeline.api_tokens
        SET membership_checked_at = now(), repos_refreshed_at = now()
      WHERE id = $1`,
    [minted.row.id],
  );

  return { token: minted.token, id: minted.row.id };
}

async function deleteSeededRows(
  pool: pg.Pool,
  tokenIds: string[],
): Promise<void> {
  await pool.query(`DELETE FROM pipeline.tasks WHERE created_by = $1`, [
    CREATED_BY,
  ]);
  await pool.query(`DELETE FROM pipeline.api_tokens WHERE id = ANY($1)`, [
    tokenIds,
  ]);
}
