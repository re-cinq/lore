import Hapi from "@hapi/hapi";
import type { Server } from "@hapi/hapi";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDgraphClient,
  deleteAdrSubtree,
  deleteSpecSubtree,
  projectAdrFile,
  projectSpecFile,
  type DgraphClientPort,
} from "@re-cinq/lore-shared";
import { setPipelinePool } from "@re-cinq/lore-server-core/features/pipeline/pipeline.js";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { buildServer } from "../app/build-server.js";
import { registerBearerScope } from "../transport/http/bearer-scope.js";
import { registerRepoGuard } from "../transport/http/repo-guard.js";
import { floorRunsRoute } from "../transport/routes/floor/floor-runs.js";
import { SIGN_IN_LIST_ONLY } from "../work/auth/repo-access.js";
import { mintApiToken } from "../work/tokens/mint-token.js";
import { restoreEnv } from "./restore-env.js";

const REPO_A = "acme/sc018-visible";
const REPO_B = "other/sc018-secret";
const CREATED_BY = "sc018-integration-test";
const SHARED_PATH = "docs/sc018-shared.md";
const SHARED_TOKEN = "sc018uniquetoken";
const SECRET_MARKER = "sc018-secret-b-marker";
const AGENT_SHARED = "sc018-agent-shared";
const AGENT_ONLY_B = "sc018-agent-only-b";
const TASK_TYPE_A = "sc018-type-a";
const TASK_TYPE_B = "sc018-type-b";
const MODEL_A = "sc018-model-a";
const MODEL_B = "sc018-model-b";
const SPEC_A_PATH = "specs/sc018-a/spec.md";
const SPEC_B_PATH = "specs/sc018-b/spec.md";
const ADR_A_PATH = "adrs/ADR-901-sc018-a.md";
const ADR_B_PATH = "adrs/ADR-902-sc018-b.md";
const AT = "2026-03-15T12:00:00Z";
const SPEND_WINDOW = "from=2026-03-15&to=2026-03-15";
const SERVICE_TOKEN = "sc018-service-token";
const CHUNK_SCHEMA = "org_shared";

interface SeededIds {
  tokenIds: string[];
  taskAId: string;
  taskBId: string;
  taskIds: string[];
  runIds: string[];
  entityIds: string[];
}

describe("SC-018: no rows of an unreadable repository from query or spanning routes", () => {
  restoreEnv();

  let pool: pg.Pool;
  let server: Server;
  let floorServer: Server;
  let dgraph: DgraphClientPort | null = null;
  let benToken = "";
  const seeded: SeededIds = {
    tokenIds: [],
    taskAId: "",
    taskBId: "",
    taskIds: [],
    runIds: [],
    entityIds: [],
  };

  beforeAll(async () => {
    configureEnvironment();
    pool = openPool();
    setPool(pool);
    setPipelinePool(pool);
    await cleanupDatabase(pool);
    await seedAllData(pool, seeded);
    dgraph = await seedDgraphDocuments();
    benToken = await createBenSession(pool, seeded.tokenIds);
    server = buildServer(() => pool, 0);
    await server.start();
    floorServer = await startFloorRouteServer(pool);
  }, 30_000);

  afterAll(async () => {
    await stopServers(server, floorServer);
    await cleanupDgraphDocuments(dgraph);
    await cleanupDatabase(pool, seeded.tokenIds);
    setPipelinePool(null as never);
    setPool(null as never);
    await pool?.end();
  }, 30_000);

  it("returns a person with no read access to B none of B's rows from every repository-in-query route", async () => {
    expect(
      await collectQueryRouteSnapshot(
        server,
        floorServer,
        benToken,
        seeded.taskBId,
      ),
    ).toEqual({
      queryDenials: expectedDenials(),
      chunksHasA: true,
      chunksHasB: false,
      byPathRepos: [REPO_A],
      searchContextHasB: false,
      memorySearchKeys: ["sc018-a-key"],
      graphHasEntityB: false,
      graphEntityBCount: 0,
      activityShared: {
        agent_id: AGENT_SHARED,
        task_count: 1,
        cost_usd: 1.25,
        created_by: CREATED_BY,
        reason: `Task for ${REPO_A}`,
        reason_type: TASK_TYPE_A,
        memory_count: 1,
      },
      activityHasOnlyB: false,
      runsAllRepos: [REPO_A, REPO_A],
      linesAllRepos: [REPO_A, REPO_A],
      runsTaskBCount: 0,
      contextLeaksB: false,
      repoStatusOnboarded: false,
      floorRunsRepos: [REPO_A],
    });
  });

  it("returns a person with no read access to B none of B's rows from every route whose answer spans repositories", async () => {
    expect(await collectSpanningRouteSnapshot(server, benToken)).toEqual({
      reposNames: [REPO_A],
      inboxRepos: [REPO_A],
      taskRepos: [REPO_A],
      tasksTotal: 1,
      taskStatsTotal: 1,
      analyticsTasksTotal: 1,
      analyticsHasTypeA: true,
      analyticsHasTypeB: false,
      overviewRepos: [REPO_A],
      overviewTypes: [TASK_TYPE_A],
      overviewTotal: 1,
      spendByRepo: [{ repo: REPO_A, usd: 1.75 }],
      spendTotalUsd: 1.75,
      spendCalls: 2,
      spendTicketLabels: [`${REPO_A}#101`],
      spendReviewLabels: [`${REPO_A}#11`],
      spendNodeIds: ["sc018-review-a", "sc018-node-a"],
      episodeRefs: [`${REPO_A}#1`],
      episodesTotal: 1,
      memoryKeys: ["sc018-a-key"],
      graphBrowseHasEntityB: false,
      graphBrowseEdgesCount: 0,
      traceSpecRepos: [REPO_A],
      traceAdrRepos: [REPO_A],
    });
  });
});

async function collectQueryRouteSnapshot(
  server: Server,
  floorServer: Server,
  token: string,
  taskBId: string,
) {
  return {
    queryDenials: await probeQueryRepoDenials(server, token),
    ...(await readChunkAndSearchSnapshot(server, token)),
    ...(await readGraphAndActivitySnapshot(server, token)),
    ...(await readRunsAndContextSnapshot(server, floorServer, token, taskBId)),
  };
}

async function readChunkAndSearchSnapshot(server: Server, token: string) {
  const chunksBody = await callRecord(server, "/api/chunks?limit=50", token);
  const byPathBody = await callRecord(
    server,
    `/api/chunks/by-path?path=${encodeURIComponent(SHARED_PATH)}`,
    token,
  );
  const searchContextBody = await callRecord(
    server,
    `/api/search-context?query=${SHARED_TOKEN}&backend=lore`,
    token,
  );
  const memorySearchBody = await callRecord(
    server,
    `/api/memory-search?q=${SHARED_TOKEN}`,
    token,
  );

  return {
    chunksHasA: hasRepoValue(chunksBody.chunks, "repo", REPO_A),
    chunksHasB: hasRepoValue(chunksBody.chunks, "repo", REPO_B),
    byPathRepos: pickStrings(byPathBody.chunks, "repo"),
    searchContextHasB: hasSubstring(
      searchContextBody.results,
      "content",
      SECRET_MARKER,
    ),
    memorySearchKeys: pickStrings(memorySearchBody.results, "key"),
  };
}

async function readGraphAndActivitySnapshot(server: Server, token: string) {
  const graphAll = await callJson(server, "/api/graph", token);
  const graphEntityB = await callJson(
    server,
    "/api/graph?entity=sc018-entity-b",
    token,
  );
  const activityBody = await callRecord(server, "/api/agent-activity", token);

  return {
    graphHasEntityB: hasGraphEntity(graphAll, "sc018-entity-b"),
    graphEntityBCount: arrayLength(graphEntityB),
    activityShared: activitySummary(
      findByKey(activityBody.agents, "agent_id", AGENT_SHARED),
    ),
    activityHasOnlyB: Boolean(
      findByKey(activityBody.agents, "agent_id", AGENT_ONLY_B),
    ),
  };
}

function activitySummary(
  row: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!row) {
    return undefined;
  }
  const { last_active: _lastActive, ...summary } = row;

  return summary;
}

async function readRunsAndContextSnapshot(
  server: Server,
  floorServer: Server,
  token: string,
  taskBId: string,
) {
  const runsAll = await callRecord(server, "/api/assembly-runs", token);
  const linesAll = await callRecord(server, "/api/assembly-lines", token);
  const runsTaskB = await callRecord(
    server,
    `/api/assembly-runs?task_id=${taskBId}`,
    token,
  );
  const contextBody = await callRecord(
    server,
    `/api/context?query=${SHARED_TOKEN}&backend=lore`,
    token,
  );
  const repoStatusBody = await callRecord(server, "/api/repo-status", token);
  const floorRunsBody = await callRecord(floorServer, "/api/floor-runs", token);

  return {
    runsAllRepos: pickStrings(runsAll.runs, "repo"),
    linesAllRepos: pickStrings(linesAll.runs, "repo"),
    runsTaskBCount: arrayLength(runsTaskB.runs),
    contextLeaksB: String(contextBody.text ?? "").includes(SECRET_MARKER),
    repoStatusOnboarded: repoStatusBody.onboarded,
    floorRunsRepos: pickStrings(floorRunsBody.runs, "repo"),
  };
}

async function collectSpanningRouteSnapshot(server: Server, token: string) {
  return {
    ...(await readCoreSpanningSnapshot(server, token)),
    ...(await readAnalyticsSpanningSnapshot(server, token)),
    ...(await readKnowledgeSpanningSnapshot(server, token)),
  };
}

async function readCoreSpanningSnapshot(server: Server, token: string) {
  const reposBody = await callRecord(server, "/api/repos", token);
  const inboxBody = await callRecord(server, "/api/inbox", token);
  const tasksBody = await callRecord(server, "/api/tasks", token);
  const statsBody = await callRecord(server, "/api/task-stats", token);

  return {
    reposNames: pickStrings(reposBody.repos, "full_name"),
    inboxRepos: pickStrings(inboxBody.items, "repo"),
    taskRepos: pickStrings(tasksBody.tasks, "target_repo"),
    tasksTotal: tasksBody.total,
    taskStatsTotal: statsBody.total,
  };
}

async function readAnalyticsSpanningSnapshot(server: Server, token: string) {
  const analyticsBody = await callRecord(
    server,
    "/api/analytics?period=all",
    token,
  );
  const overviewBody = await callRecord(
    server,
    "/api/analytics-overview",
    token,
  );
  const spendBody = await callRecord(
    server,
    `/api/analytics/spend-window?${SPEND_WINDOW}`,
    token,
  );

  return {
    analyticsTasksTotal: nestedNumber(analyticsBody.tasks, "total"),
    analyticsHasTypeA: Boolean(
      findByKey(analyticsBody.by_type, "task_type", TASK_TYPE_A),
    ),
    analyticsHasTypeB: Boolean(
      findByKey(analyticsBody.by_type, "task_type", TASK_TYPE_B),
    ),
    overviewRepos: pickStrings(overviewBody.usage_by_repo, "target_repo"),
    overviewTypes: pickStrings(overviewBody.usage_by_task_type, "task_type"),
    overviewTotal: Number(nestedValue(overviewBody.task_summary, "total")),
    spendByRepo: nestedValue(spendBody.llm, "by_repo"),
    spendTotalUsd: nestedNumber(spendBody.llm, "total_usd"),
    spendCalls: nestedNumber(spendBody.llm, "calls"),
    spendTicketLabels: pickStrings(
      nestedValue(spendBody.unit_costs, "tickets.most"),
      "label",
    ),
    spendReviewLabels: pickStrings(
      nestedValue(spendBody.unit_costs, "reviews.per_pr.most"),
      "label",
    ),
    spendNodeIds: pickStrings(
      nestedValue(spendBody.unit_costs, "nodes"),
      "node_id",
    ),
  };
}

async function readKnowledgeSpanningSnapshot(server: Server, token: string) {
  const episodesBody = await callRecord(
    server,
    `/api/episodes?agent=${AGENT_SHARED}`,
    token,
  );
  const memoriesBody = await callRecord(
    server,
    `/api/memories?agent=${AGENT_SHARED}`,
    token,
  );
  const graphBrowseBody = await callRecord(
    server,
    "/api/graph-browse?entity=sc018-entity-b",
    token,
  );
  const specsBody = await callRecord(server, "/api/trace/specs", token);
  const adrsBody = await callRecord(server, "/api/trace/adrs", token);

  return {
    episodeRefs: pickStrings(episodesBody.episodes, "ref"),
    episodesTotal: episodesBody.total,
    memoryKeys: pickStrings(memoriesBody.memories, "key"),
    graphBrowseHasEntityB: hasRepoValue(
      graphBrowseBody.entities,
      "repo",
      REPO_B,
    ),
    graphBrowseEdgesCount: arrayLength(graphBrowseBody.edges),
    traceSpecRepos: pickStrings(specsBody.specs, "repo").filter(
      (repo) => repo === REPO_A || repo === REPO_B,
    ),
    traceAdrRepos: pickStrings(adrsBody.adrs, "repo").filter(
      (repo) => repo === REPO_A || repo === REPO_B,
    ),
  };
}

function configureEnvironment(): void {
  process.env.LORE_INGEST_TOKEN = SERVICE_TOKEN;
  process.env.LORE_DGRAPH_HTTP =
    process.env.LORE_DGRAPH_HTTP || "http://localhost:8081";
  delete process.env.GITHUB_ORG;
}

function openPool(): pg.Pool {
  return new pg.Pool({
    host: process.env.LORE_DB_HOST || "localhost",
    port: parseInt(process.env.LORE_DB_PORT || "5432"),
    database: process.env.LORE_DB_NAME || "lore",
    user: process.env.LORE_DB_USER || "lore",
    password: process.env.LORE_DB_PASSWORD || "test",
  });
}

async function createBenSession(
  pool: pg.Pool,
  tokenIds: string[],
): Promise<string> {
  const minted = await mintApiToken(pool, {
    name: "sc018-ben-session",
    scopes: ["read", "write", "admin"],
    createdBy: "ben",
    expiresAt: null,
    kind: "user",
    user: {
      login: "ben",
      displayName: "Ben",
      avatarUrl: "",
      repos: [REPO_A],
      githubId: 990818,
    },
  });

  tokenIds.push(minted.row.id);
  await pool.query(
    `UPDATE pipeline.api_tokens
        SET membership_checked_at = now(), repos_refreshed_at = now()
      WHERE id = $1`,
    [minted.row.id],
  );

  return minted.token;
}

async function startFloorRouteServer(pool: pg.Pool): Promise<Server> {
  const server = Hapi.server({ port: 0, host: "127.0.0.1" });

  registerBearerScope(server, () => pool);
  registerRepoGuard(server, SIGN_IN_LIST_ONLY);
  server.route(
    floorRunsRoute(
      async () => ({
        runs: [sampleFloorRun("fr-a", REPO_A), sampleFloorRun("fr-b", REPO_B)],
        next_cursor: null,
      }),
      async () => true,
    ),
  );
  await server.start();

  return server;
}

function sampleFloorRun(id: string, repo: string) {
  return {
    id,
    blueprint_name: "implementation-loop",
    definition_name: "implementation-loop",
    task_id: null,
    repo,
    branch: "main",
    subject_key: null,
    engine: "floor",
    status: "running",
    outcome: null,
    reason: null,
    created_at: AT,
    started_at: AT,
    finished_at: null,
    args_pr_number: null,
    spec_plan_summary: null,
    pr_url: null,
    task_pr_number: null,
    issue_url: null,
    issue_number: null,
    created_by: null,
    cost_usd: null,
    pipeline: [],
  };
}

async function stopServers(
  ...servers: Array<Server | undefined>
): Promise<void> {
  for (const srv of servers) {
    if (srv) {
      await srv.stop();
    }
  }
}

async function seedAllData(pool: pg.Pool, seeded: SeededIds): Promise<void> {
  await seedRepos(pool);
  await seedTasksAndRuns(pool, seeded);
  await seedChunks(pool);
  await seedMemoryAndGraph(pool, seeded);
}

async function seedRepos(pool: pg.Pool): Promise<void> {
  await pool.query(
    `INSERT INTO lore.repos (owner, name, full_name, onboarding_pr_merged, onboarding_pr_url)
     VALUES ('acme', 'sc018-visible', $1, false, 'https://github.com/acme/sc018-visible/pull/1'),
            ('other', 'sc018-secret', $2, false, 'https://github.com/other/sc018-secret/pull/2')`,
    [REPO_A, REPO_B],
  );
}

async function seedTasksAndRuns(
  pool: pg.Pool,
  seeded: SeededIds,
): Promise<void> {
  const taskA = await insertTask(pool, {
    repo: REPO_A,
    taskType: TASK_TYPE_A,
    agentId: AGENT_SHARED,
    status: "pr-created",
    issueUrl: `https://github.com/${REPO_A}/issues/101`,
    issueNumber: 101,
  });
  const taskB = await insertTask(pool, {
    repo: REPO_B,
    taskType: TASK_TYPE_B,
    agentId: AGENT_SHARED,
    status: "failed",
    issueUrl: `https://github.com/${REPO_B}/issues/202`,
    issueNumber: 202,
  });
  const taskB2 = await insertTask(pool, {
    repo: REPO_B,
    taskType: TASK_TYPE_B,
    agentId: AGENT_ONLY_B,
    status: "pending",
    issueUrl: null,
    issueNumber: null,
  });

  seeded.taskAId = taskA;
  seeded.taskBId = taskB;
  seeded.taskIds.push(taskA, taskB, taskB2);

  await seedRunsAndCalls(pool, seeded);
}

async function insertTask(
  pool: pg.Pool,
  input: {
    repo: string;
    taskType: string;
    agentId: string;
    status: string;
    issueUrl: string | null;
    issueNumber: number | null;
  },
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO pipeline.tasks
       (description, task_type, status, target_repo, agent_id, created_by, issue_url, issue_number)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [
      `Task for ${input.repo}`,
      input.taskType,
      input.status,
      input.repo,
      input.agentId,
      CREATED_BY,
      input.issueUrl,
      input.issueNumber,
    ],
  );

  return rows[0].id;
}

async function seedRunsAndCalls(
  pool: pg.Pool,
  seeded: SeededIds,
): Promise<void> {
  const runA = await insertRun(pool, {
    repo: REPO_A,
    blueprint: "implementation-loop",
    taskId: seeded.taskAId,
    branch: "issue-101",
    args: {},
  });
  const runB = await insertRun(pool, {
    repo: REPO_B,
    blueprint: "implementation-loop",
    taskId: seeded.taskBId,
    branch: "issue-202",
    args: {},
  });
  const runA2 = await insertRun(pool, {
    repo: REPO_A,
    blueprint: "code-review",
    taskId: null,
    branch: "pr-11",
    args: { pr_number: 11 },
  });
  const runB2 = await insertRun(pool, {
    repo: REPO_B,
    blueprint: "code-review",
    taskId: null,
    branch: "pr-22",
    args: { pr_number: 22 },
  });

  seeded.runIds.push(runA, runB, runA2, runB2);
  await insertVisitAndCall(pool, {
    taskId: seeded.taskAId,
    runId: runA,
    nodeId: "sc018-node-a",
    model: MODEL_A,
    costUsd: 1.25,
  });
  await insertVisitAndCall(pool, {
    taskId: seeded.taskBId,
    runId: runB,
    nodeId: "sc018-node-b",
    model: MODEL_B,
    costUsd: 7.5,
  });
  await insertVisitAndCall(pool, {
    taskId: null,
    runId: runA2,
    nodeId: "sc018-review-a",
    model: MODEL_A,
    costUsd: 0.5,
  });
  await insertVisitAndCall(pool, {
    taskId: null,
    runId: runB2,
    nodeId: "sc018-review-b",
    model: MODEL_B,
    costUsd: 4.0,
  });
}

async function insertRun(
  pool: pg.Pool,
  input: {
    repo: string;
    blueprint: string;
    taskId: string | null;
    branch: string;
    args: Record<string, unknown>;
  },
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO pipeline.assembly_runs (blueprint_name, repo, task_id, branch, args, status)
     VALUES ($1, $2, $3, $4, $5::jsonb, 'succeeded')
     RETURNING id`,
    [
      input.blueprint,
      input.repo,
      input.taskId,
      input.branch,
      JSON.stringify(input.args),
    ],
  );

  return rows[0].id;
}

async function insertVisitAndCall(
  pool: pg.Pool,
  input: {
    taskId: string | null;
    runId: string;
    nodeId: string;
    model: string;
    costUsd: number;
  },
): Promise<void> {
  const { rows } = await pool.query<{ station_run_id: string }>(
    `INSERT INTO pipeline.station_runs (assembly_run_id, node_id, iteration, outcome)
     VALUES ($1, $2, 1, 'success')
     RETURNING station_run_id`,
    [input.runId, input.nodeId],
  );

  await pool.query(
    `INSERT INTO pipeline.llm_calls
       (task_id, assembly_line_id, station_run_id, model, input_tokens, output_tokens, cost_usd, duration_ms, created_at)
     VALUES ($1, $2, $3, $4, 100, 25, $5, 100, $6)`,
    [
      input.taskId,
      input.runId,
      rows[0].station_run_id,
      input.model,
      input.costUsd,
      AT,
    ],
  );
}

async function seedChunks(pool: pg.Pool): Promise<void> {
  await pool.query(
    `INSERT INTO ${CHUNK_SCHEMA}.chunks (content, content_type, repo, file_path, metadata)
     VALUES ($1, 'doc', $2, $3, '{}'::jsonb),
            ($4, 'doc', $5, $3, '{}'::jsonb)`,
    [
      `Visible chunk ${SHARED_TOKEN} sc018-visible-a-marker`,
      REPO_A,
      SHARED_PATH,
      `Secret chunk ${SHARED_TOKEN} ${SECRET_MARKER}`,
      REPO_B,
    ],
  );
}

async function seedMemoryAndGraph(
  pool: pg.Pool,
  seeded: SeededIds,
): Promise<void> {
  await pool.query(
    `INSERT INTO memory.memories (agent_id, key, value, repo)
     VALUES ($1, 'sc018-a-key', $2, $3),
            ($1, 'sc018-b-key', $4, $5)`,
    [
      AGENT_SHARED,
      `Visible memory ${SHARED_TOKEN} sc018-visible-a-marker`,
      REPO_A,
      `Secret memory ${SHARED_TOKEN} ${SECRET_MARKER}`,
      REPO_B,
    ],
  );
  await pool.query(
    `INSERT INTO memory.episodes (agent_id, content, content_hash, source, ref)
     VALUES ($1, $2, 'sc018-hash-a', 'session', $3),
            ($1, $4, 'sc018-hash-b', 'session', $5)`,
    [
      AGENT_SHARED,
      `Visible episode ${SHARED_TOKEN}`,
      `${REPO_A}#1`,
      `Secret episode ${SHARED_TOKEN} ${SECRET_MARKER}`,
      `${REPO_B}#2`,
    ],
  );
  await seedGraphEntities(pool, seeded);
}

async function seedGraphEntities(
  pool: pg.Pool,
  seeded: SeededIds,
): Promise<void> {
  const entityA = await insertEntity(pool, "sc018-entity-a", REPO_A);
  const entityA2 = await insertEntity(pool, "sc018-entity-a2", REPO_A);
  const entityB = await insertEntity(pool, "sc018-entity-b", REPO_B);
  const entityB2 = await insertEntity(pool, "sc018-entity-b2", REPO_B);

  seeded.entityIds.push(entityA, entityA2, entityB, entityB2);
  await pool.query(
    `INSERT INTO memory.edges (source_id, target_id, relation_type)
     VALUES ($1, $2, 'uses'),
            ($3, $4, 'uses')`,
    [entityA, entityA2, entityB, entityB2],
  );
}

async function insertEntity(
  pool: pg.Pool,
  name: string,
  repo: string,
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO memory.entities (name, entity_type, repo)
     VALUES ($1, 'service', $2)
     RETURNING id`,
    [name, repo],
  );

  return rows[0].id;
}

async function seedDgraphDocuments(): Promise<DgraphClientPort | null> {
  const client = createDgraphClient(process.env);

  if (!client) {
    return null;
  }

  const embedNull = async (texts: string[]) => texts.map(() => null);
  const nl = String.fromCharCode(10);

  await projectSpecFile(
    {
      repo: REPO_A,
      filePath: SPEC_A_PATH,
      content: ["# Spec A", "", "Visible specification."].join(nl),
    },
    client,
    { embed: embedNull, force: true },
  );
  await projectSpecFile(
    {
      repo: REPO_B,
      filePath: SPEC_B_PATH,
      content: ["# Spec B", "", "Secret specification."].join(nl),
    },
    client,
    { embed: embedNull, force: true },
  );
  await projectAdrFile(
    {
      repo: REPO_A,
      filePath: ADR_A_PATH,
      content: ["# ADR-901", "", "Visible decision."].join(nl),
    },
    client,
    { force: true },
  );
  await projectAdrFile(
    {
      repo: REPO_B,
      filePath: ADR_B_PATH,
      content: ["# ADR-902", "", "Secret decision."].join(nl),
    },
    client,
    { force: true },
  );

  return client;
}

async function cleanupDgraphDocuments(
  client: DgraphClientPort | null,
): Promise<void> {
  if (!client) {
    return;
  }
  await deleteSpecSubtree(client, REPO_A, SPEC_A_PATH).catch(() => undefined);
  await deleteSpecSubtree(client, REPO_B, SPEC_B_PATH).catch(() => undefined);
  await deleteAdrSubtree(client, REPO_A, ADR_A_PATH).catch(() => undefined);
  await deleteAdrSubtree(client, REPO_B, ADR_B_PATH).catch(() => undefined);
}

async function cleanupDatabase(
  pool: pg.Pool | undefined,
  tokenIds: string[] = [],
): Promise<void> {
  if (!pool) {
    return;
  }
  await pool.query(
    `DELETE FROM pipeline.llm_calls
      WHERE task_id IN (SELECT id FROM pipeline.tasks WHERE created_by = $1)
         OR assembly_line_id IN (SELECT id FROM pipeline.assembly_runs WHERE repo = ANY($2))`,
    [CREATED_BY, [REPO_A, REPO_B]],
  );
  await pool.query(
    `DELETE FROM pipeline.station_runs
      WHERE assembly_run_id IN (SELECT id FROM pipeline.assembly_runs WHERE repo = ANY($1))`,
    [[REPO_A, REPO_B]],
  );
  await pool.query(`DELETE FROM pipeline.assembly_runs WHERE repo = ANY($1)`, [
    [REPO_A, REPO_B],
  ]);
  await pool.query(`DELETE FROM pipeline.tasks WHERE created_by = $1`, [
    CREATED_BY,
  ]);
  await pool.query(`DELETE FROM ${CHUNK_SCHEMA}.chunks WHERE repo = ANY($1)`, [
    [REPO_A, REPO_B],
  ]);
  await pool.query(`DELETE FROM memory.memories WHERE agent_id = $1`, [
    AGENT_SHARED,
  ]);
  await pool.query(`DELETE FROM memory.episodes WHERE agent_id = $1`, [
    AGENT_SHARED,
  ]);
  await pool.query(
    `DELETE FROM memory.edges
      WHERE source_id IN (SELECT id FROM memory.entities WHERE repo = ANY($1))
         OR target_id IN (SELECT id FROM memory.entities WHERE repo = ANY($1))`,
    [[REPO_A, REPO_B]],
  );
  await pool.query(`DELETE FROM memory.entities WHERE repo = ANY($1)`, [
    [REPO_A, REPO_B],
  ]);
  await pool.query(`DELETE FROM lore.repos WHERE full_name = ANY($1)`, [
    [REPO_A, REPO_B],
  ]);

  if (tokenIds.length > 0) {
    await pool.query(`DELETE FROM pipeline.api_tokens WHERE id = ANY($1)`, [
      tokenIds,
    ]);
  }
}

const QUERY_REPO_ROUTES = [
  `/api/repo-status?repo=${REPO_B}`,
  `/api/pr-status?repo=${REPO_B}&pr_number=1`,
  `/api/context?repo=${REPO_B}&query=${SHARED_TOKEN}`,
  `/api/context-evals/documents?repo=${REPO_B}`,
  `/api/chunks?repo=${REPO_B}`,
  `/api/chunk-types?repo=${REPO_B}`,
  `/api/chunks/by-path?repo=${REPO_B}&path=${encodeURIComponent(SHARED_PATH)}`,
  `/api/search-context?repo=${REPO_B}&query=${SHARED_TOKEN}`,
  `/api/memory-search?repo=${REPO_B}&q=${SHARED_TOKEN}`,
  `/api/graph?repo=${REPO_B}`,
  `/api/repo-tasks?repo=${REPO_B}`,
  `/api/agent-activity?repo=${REPO_B}`,
  `/api/audit-log?repo=${REPO_B}&event_types=pr_merged`,
  `/api/events?repo=${REPO_B}`,
  `/api/assembly-runs?repo=${REPO_B}`,
  `/api/assembly-lines?repo=${REPO_B}`,
  `/api/floor-runs?repo=${REPO_B}`,
];

async function probeQueryRepoDenials(
  server: Server,
  token: string,
): Promise<Record<string, number>> {
  const statuses: Record<string, number> = {};

  for (const url of QUERY_REPO_ROUTES) {
    const res = await server.inject({
      method: "GET",
      url,
      headers: { authorization: `Bearer ${token}` },
    });

    statuses[url] = res.statusCode;
  }

  return statuses;
}

function expectedDenials(): Record<string, number> {
  return Object.fromEntries(QUERY_REPO_ROUTES.map((url) => [url, 403]));
}

async function callJson(
  server: Server,
  url: string,
  token: string,
): Promise<unknown> {
  const res = await server.inject({
    method: "GET",
    url,
    headers: { authorization: `Bearer ${token}` },
  });

  if (res.statusCode !== 200) {
    throw new Error(`GET ${url} returned ${res.statusCode}: ${res.payload}`);
  }

  return JSON.parse(res.payload);
}

async function callRecord(
  server: Server,
  url: string,
  token: string,
): Promise<Record<string, unknown>> {
  return (await callJson(server, url, token)) as Record<string, unknown>;
}

function hasRepoValue(value: unknown, field: string, target: string): boolean {
  return pickStrings(value, field).includes(target);
}

function hasSubstring(
  value: unknown,
  field: string,
  substring: string,
): boolean {
  return pickStrings(value, field).some((text) => text.includes(substring));
}

function pickStrings(value: unknown, field: string): string[] {
  return asRecords(value)
    .map((row) => row[field])
    .filter((entry): entry is string => typeof entry === "string");
}

function hasGraphEntity(edges: unknown, entityName: string): boolean {
  return asRecords(edges).some(
    (edge) => edge.entity === entityName || edge.related_entity === entityName,
  );
}

function findByKey(
  value: unknown,
  field: string,
  expected: string,
): Record<string, unknown> | undefined {
  return asRecords(value).find((row) => row[field] === expected);
}

function asRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
}

function arrayLength(value: unknown): number {
  return Array.isArray(value) ? value.length : -1;
}

function nestedValue(parent: unknown, path: string): unknown {
  let cursor: unknown = parent;

  for (const key of path.split(".")) {
    if (cursor === null || typeof cursor !== "object") {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[key];
  }

  return cursor;
}

function nestedNumber(parent: unknown, path: string): number {
  const value = nestedValue(parent, path);

  return typeof value === "number" ? value : -1;
}
