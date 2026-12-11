/** Single source of truth for /api/* routes; the OpenAPI generator walks this array (ADR-035). It is the api layer's own composition, so the generator can read it without reaching into the server that mounts it. */

import type { Pool } from "pg";
import type { ServerRoute } from "@hapi/hapi";
import { selfRoutes } from "./routes/platform/platform-routes.js";
import { authRoutes } from "./routes/auth/auth-routes.js";
import { repoStatusRoute } from "./routes/repos/repo-status.js";
import { reposRoutes } from "./routes/repos/repos.js";
import { repoRecordRoute } from "./routes/repos/repo-record.js";
import { orgSettingsRoutes } from "./routes/repos/org-settings.js";
import { repoSettingsRoute } from "./routes/repos/repo-settings.js";
import { repoCiTokenRoute } from "./routes/repos/ci-token.js";
import { markOnboardedRoute } from "./routes/repos/repo-onboarded.js";
import { repositoryMovesRoute } from "./routes/admin/repository-moves.js";
import { reconcileRepoRoute } from "./routes/repos/reconcile-repo.js";
import { utopiaRoutes } from "./routes/repos/utopia/routes.js";
import { prStatusRoute } from "./routes/repos/pr-status.js";
import { pullFilesRoute } from "./routes/repos/pull-files.js";
import { githubReadRoutes } from "./routes/repos/github-file.js";
import { ciFailuresRoute } from "./routes/repos/ci-failures.js";
import { ciJobLogRoute } from "./routes/repos/ci-job-log.js";
import { issueRoutes } from "./routes/issues/issue-routes.js";
import { knowledgeRoutes } from "./routes/knowledge/knowledge-routes.js";
import { autoMergeKpisRoute } from "./routes/repos/auto-merge-kpis.js";
import { triageRoute } from "./routes/triage/triage.js";
import { contextRoutes } from "./routes/context/context.js";
import { contextEvalRoute } from "./routes/context-evals/context-evals.js";
import { contextEvalTicketRoute } from "./routes/context-evals/context-eval-ticket.js";
import { contextEvalDocumentsRoute } from "./routes/context-evals/context-eval-documents.js";
import { chunkBrowseRoutes } from "./routes/context/chunks-browse.js";
import { graphRoute } from "./routes/graph/graph.js";
import { getTaskRoute } from "./routes/tasks/get-task.js";
import { listTasksRoute } from "./routes/tasks/list-tasks.js";
import { timelineRoute } from "./routes/tasks/task-timeline.js";
import { taskViewRoutes } from "./routes/tasks/task-views.js";
import { assemblyLineRoutes } from "./routes/assembly-lines/assembly-lines.js";
import { runReadRoute } from "./routes/assembly-lines/run-read.js";
import { runPullFilesRoute } from "./routes/assembly-lines/run-pull-files.js";
import { runDodRoute } from "./routes/assembly-lines/run-dod.js";
import { floorRunsStreamTokenRoute } from "./routes/floor/floor-runs-stream-token.js";
import { runStreamTokenRoute } from "./routes/assembly-lines/run-stream-token.js";
import { taskByPrRoute } from "./routes/tasks/task-by-pr.js";
import {
  taskLogsGetRoute,
  taskLogsPostRoute,
} from "./routes/tasks/task-logs.js";
import { jobRunLogsRoute } from "./routes/tasks/job-run-logs.js";
import { taskPostRoute } from "./routes/tasks/task-post.js";
import { taskGroupRoute } from "./routes/tasks/task-group.js";
import { memoryRoute } from "./routes/memory/memory.js";
import { memoryBrowseRoutes } from "./routes/memory/memory-browse.js";
import { episodeRoute } from "./routes/memory/episode.js";
import { sessionSummaryRoute } from "./routes/memory/session-summary.js";
import { ingestRoute } from "./routes/ingest/ingest.js";
import { ingestGraphRoute } from "./routes/ingest/ingest-graph.js";
import { ingestStateRoute } from "./routes/ingest/ingest-state.js";
import { ingestDeltaRoute } from "./routes/ingest/ingest-delta.js";
import { specLinksParseRoute } from "./routes/spec-links/spec-links-parse.js";
import { eventPayloadRoute } from "./routes/ingest/event-payload.js";
import { embeddingsRoute } from "./routes/ingest/embeddings.js";
import { reembedRoute } from "./routes/ingest/reembed.js";
import { setupRoutes } from "./routes/repos/onboard.js";
import { blockedReasonsRoutes } from "./routes/blocked-reasons.js";
import { slackWebhookRoute } from "./routes/webhooks/webhook-slack.js";
import { githubWebhookRoute } from "./routes/webhooks/webhook-github.js";
import { githubAppWebhookRoute } from "./routes/webhooks/webhook-github-app.js";
import { slackEventsRoute } from "./routes/webhooks/webhook-slack-events.js";
import { incidentWebhookRoute } from "./routes/webhooks/webhook-incident.js";
import { repoWebhookRoutes } from "./routes/webhooks/webhook.js";
import { onboardingRoutes } from "./routes/onboarding/onboarding-validate.js";
import { tokensRoute } from "./routes/tokens/tokens.js";
import { sharedTokenReadinessRoute } from "./routes/shared-token/readiness.js";
import { agentDefinitionRoutes } from "./routes/agent-definitions/agent-definition-routes.js";
import { analyticsRoutes } from "./routes/analytics/analytics-routes.js";
import { impactRoute } from "./routes/impact/impact.js";
import { impactBaseRoute } from "./routes/impact/impact-base.js";
import { traceRoute } from "./routes/trace/trace.js";
import { testsCoveringBatchRoute } from "./routes/trace/trace-tests-covering-batch.js";
import { explainCodeRoute } from "./routes/explain/explain-code.js";
import { chunksRoute } from "./routes/repos/chunks.js";
import { searchContextRoute } from "./routes/context/search-context.js";
import { chunksPruneRoute } from "./routes/repos/chunks-prune.js";
import { stationDataRoutes } from "./routes/repos/station-data.js";
import { traceAdrsRoute } from "./routes/trace/trace-adrs.js";
import { traceSpecsRoute } from "./routes/trace/trace-specs.js";
import { plansRoutes } from "./routes/plans/plans.js";
import { planRunStreamTokenRoute } from "./routes/plans/plan-run-stream-token.js";
import { planLifecycleRoutes } from "./routes/plans/plan-lifecycle.js";
import type { PlanVerbSeams } from "./routes/plans/plan-verbs-for.js";
import { implementationLoopRoutes } from "./routes/backlog/backlog.js";
import { loopsRoutes } from "./routes/loops/loops.js";
import { changelogRoutes } from "./routes/changelog/changelog-routes.js";
import { mirrorMoveRoute } from "./routes/mirror/mirror-move.js";
import { openApiJsonRoute, docsRoute } from "./routes/openapi/openapi.js";
import { inClusterRoutes } from "./routes/floor/in-cluster-routes.js";
import { reviewStartRoute } from "./routes/floor/review-start.js";
import { runNodeRoute } from "./routes/floor/run-node.js";
import { upgradeRoutes } from "./routes/floor/upgrade-run.js";
import { cancelRunRoute } from "./routes/floor/cancel-run.js";
import { runTurnsRoute, turnPageReader } from "./routes/floor/run-turns.js";
import { runEventsRoute, eventPageReader } from "./routes/floor/run-events.js";
import { nodeLogsRoute, nodeLogsReader } from "./routes/floor/node-logs.js";
import { floorRunBlob, runBlobRoute } from "./routes/floor/run-blob.js";
import {
  blobPreviewsRoute,
  floorBlobPreviews,
} from "./routes/floor/blob-previews.js";
import { floorRunBag, runBagRoute } from "./routes/floor/run-bag.js";
import { stationServiceFloorRoutes } from "./routes/floor/station-service-routes.js";
import {
  floorVisitEvents,
  floorVisitModelCalls,
  visitEventsRoute,
  visitModelCallsRoute,
} from "./routes/floor/visit-reads.js";
import { storedRunHistoryOf } from "../work/floor/stored-run-history-pg.js";
import { githubInstallationsRoute } from "./routes/github-installations/record-installation.js";
import { githubInstallationsListRoute } from "./routes/github-installations/list-installations.js";
import { githubAppHealthRoute } from "./routes/github-installations/app-health.js";
import { skillDefinitionsRoutes } from "./routes/skill-definitions/skills.js";
import { inboxRoutes } from "./routes/inbox/inbox-routes.js";

type PoolGetter = () => Pool | null;

/** Every route the API serves, grouped by the thing it acts on. */
export function routeList(
  getPool: PoolGetter,
  plans: PlanVerbSeams = {},
): ServerRoute[] {
  return [
    ...platformRoutes(getPool),
    ...authRoutes(getPool),
    ...repoRoutes(getPool),
    ...taskRoutes(getPool, plans),
    ...memoryRoutes(getPool),
    ...ingestRoutes(getPool),
    ...webhookRoutes(getPool),
    ...integrationRoutes(getPool),
    ...agentDefinitionRoutes(getPool),
    ...skillDefinitionsRoutes(getPool),
    ...analyticsRoutes(getPool),
    ...traceRoutes(getPool),
    ...inboxRoutes(getPool),
  ];
}

/** What the platform lends the GitHub App and the floor: the floor's git credential, the line start an outside station service asks for, the installations, and the review and the stations the run page starts. */
function integrationRoutes(getPool: PoolGetter): ServerRoute[] {
  return [
    ...inClusterRoutes(getPool),
    reviewStartRoute(),
    runNodeRoute(getPool),
    ...upgradeRoutes(),
    cancelRunRoute(undefined, getPool),
    ...stationServiceFloorRoutes(getPool),
    ...runHistoryRoutes(getPool),
    githubInstallationsRoute(getPool),
    githubInstallationsListRoute(getPool),
    githubAppHealthRoute(),
  ];
}

/** The service describing and serving itself: health, model status, the versions of every part, the binary, and the OpenAPI docs. */
const platformRoutes = (getPool: PoolGetter): ServerRoute[] => [
  ...selfRoutes(getPool),
  openApiJsonRoute(getPool, routeList),
  docsRoute(getPool, routeList),
];

/** A repo and what Lore knows about it: its record, its settings, and its external state. */
function repoRoutes(getPool: PoolGetter): ServerRoute[] {
  return [
    repoStatusRoute(getPool),
    ...reposRoutes(getPool),
    repoRecordRoute(),
    ...orgSettingsRoutes(getPool),
    repoSettingsRoute(getPool),
    ...repoMoveRoutes(getPool),
    ...utopiaRoutes(getPool),
    prStatusRoute(getPool),
    ...githubRoutes(),
    ...issueRoutes(getPool),
    autoMergeKpisRoute(getPool),
    triageRoute(),
    ...setupRoutes(getPool),
    ...blockedReasonsRoutes(getPool),
    ...contextAndGraphRoutes(getPool),
  ];
}

/** Moving onboarded repositories off the shared token onto per-repository credentials. */
const repoMoveRoutes = (getPool: PoolGetter): ServerRoute[] => [
  repoCiTokenRoute(getPool),
  markOnboardedRoute(getPool),
  reconcileRepoRoute(getPool),
  repositoryMovesRoute(getPool),
];

/** What a repo's pull requests, files and CI say on GitHub. */
const githubRoutes = (): ServerRoute[] => [
  pullFilesRoute(),
  ...githubReadRoutes(),
  ciFailuresRoute(),
  ciJobLogRoute(),
];

/** The context, evaluation, and graph read off a repo. */
function contextAndGraphRoutes(getPool: PoolGetter): ServerRoute[] {
  return [
    ...contextRoutes(getPool),
    ...knowledgeRoutes(getPool),
    contextEvalRoute(getPool),
    contextEvalTicketRoute(getPool),
    contextEvalDocumentsRoute(getPool),
    ...chunkBrowseRoutes(getPool),
    graphRoute(getPool),
  ];
}

/** Pipeline tasks and the assembly runs that execute them; the emitted order is the order the OpenAPI generator walks, so the two halves stay concatenated rather than interleaved. */
function taskRoutes(getPool: PoolGetter, plans: PlanVerbSeams): ServerRoute[] {
  return [...taskRunRoutes(getPool), ...backlogRoutes(getPool, plans)];
}

/** One task: its record, the runs that executed it, and the logs those runs left behind. */
function taskRunRoutes(getPool: PoolGetter): ServerRoute[] {
  return [
    getTaskRoute(getPool),
    listTasksRoute(),
    timelineRoute(getPool),
    ...taskViewRoutes(getPool),
    ...assemblyLineRoutes(getPool),
    runReadRoute(getPool),
    runPullFilesRoute(getPool),
    runDodRoute(getPool),
    runStreamTokenRoute(getPool),
    floorRunsStreamTokenRoute(getPool),
    planRunStreamTokenRoute(getPool),
    taskByPrRoute(getPool),
    taskLogsGetRoute(getPool),
    jobRunLogsRoute(),
    taskPostRoute(getPool),
    taskGroupRoute(getPool),
  ];
}

/** The feature backlog, the plans above it, and the transcript sinks a running node writes into. */
function backlogRoutes(
  getPool: PoolGetter,
  plans: PlanVerbSeams,
): ServerRoute[] {
  return [
    taskLogsPostRoute(),
    ...plansRoutes(getPool, plans),
    ...planLifecycleRoutes({ ...plans, service: plans.service!, getPool }),
    ...implementationLoopRoutes(getPool),
    ...loopsRoutes(getPool),
    ...changelogRoutes(getPool),
    mirrorMoveRoute(getPool),
  ];
}

/** Agent memory: entries, episodes, and the session summaries facts are extracted from. */
function memoryRoutes(getPool: PoolGetter): ServerRoute[] {
  return [
    memoryRoute(getPool),
    ...memoryBrowseRoutes(getPool),
    episodeRoute(getPool),
    sessionSummaryRoute(getPool),
  ];
}

/** Everything that writes knowledge in, plus the embedding call the writes depend on. */
function ingestRoutes(getPool: PoolGetter): ServerRoute[] {
  return [
    ingestRoute(getPool),
    ingestGraphRoute(),
    ingestStateRoute(getPool),
    ingestDeltaRoute(getPool),
    specLinksParseRoute(),
    eventPayloadRoute(getPool),
    embeddingsRoute(),
    // The sweep is a write of knowledge (rows leave the store), not a graph read.
    chunksPruneRoute(getPool),
    reembedRoute(getPool),
  ];
}

/** Inbound from other systems, and the credentials that gate them. */
function webhookRoutes(getPool: PoolGetter): ServerRoute[] {
  return [
    slackWebhookRoute(),
    githubWebhookRoute(getPool),
    githubAppWebhookRoute(getPool),
    slackEventsRoute(),
    incidentWebhookRoute(getPool),
    ...repoWebhookRoutes(getPool),
    ...onboardingRoutes(getPool),
    ...tokensRoute(getPool),
    sharedTokenReadinessRoute(getPool),
  ];
}

/** The spec-traceability graph: impact, documents, and the chunks behind them. */
function traceRoutes(getPool: PoolGetter): ServerRoute[] {
  return [
    impactRoute(getPool),
    impactBaseRoute(getPool),
    traceRoute(),
    testsCoveringBatchRoute(),
    explainCodeRoute(),
    chunksRoute(),
    // The corpus search the MCP adapter proxies; without it lore_search_context can only grep the caller's checkout.
    searchContextRoute(getPool),
    ...stationDataRoutes(getPool),
    traceAdrsRoute(),
    traceSpecsRoute(),
  ];
}

/** A run's turns, events, node logs, the blobs it references and its bag, answered from Postgres for a run it has and from the external floor otherwise. */
function runHistoryRoutes(getPool: PoolGetter): ServerRoute[] {
  const stored = storedRunHistoryOf(getPool);

  return [
    runTurnsRoute(turnPageReader(stored)),
    runEventsRoute(eventPageReader(stored)),
    nodeLogsRoute(nodeLogsReader(stored)),
    runBlobRoute(floorRunBlob),
    blobPreviewsRoute(floorBlobPreviews),
    runBagRoute(floorRunBag),
    visitModelCallsRoute(floorVisitModelCalls),
    visitEventsRoute(floorVisitEvents),
  ];
}
