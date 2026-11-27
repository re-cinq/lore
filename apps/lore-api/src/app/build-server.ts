import {
  floorClient,
  floorConfigured,
} from "@re-cinq/lore-shared/floor/floor-client.js";
import { startMarkRunTokensWorker } from "../work/floor/mark-run-tokens.js";
import { startRevokeRunTokensWorker } from "../work/floor/revoke-run-tokens.js";
import "@re-cinq/lore-shared/http/hapi-params.js";
/** Lore-api HTTP server construction (hapi, ADR-033); shared by production and tests via buildServer. */

import {
  beatSharedTokenWindow,
  startSharedTokenWindow,
} from "../transport/http/shared-token-use.js";
import type { Pool } from "pg";
import { collabLivenessExtension } from "../work/plans/collab-liveness.js";
import { routeList } from "../transport/route-list.js";
import type { PlanVerbSeams } from "../transport/routes/plans/plan-verbs-for.js";
import Hapi, { type ServerRoute } from "@hapi/hapi";
import { registerRequestTracing } from "@re-cinq/lore-shared/http/tracing.js";
import { traceHttp } from "@re-cinq/lore-server-core/platform/otel.js";
import { rateLimit, resolvePrincipal } from "../transport/http/auth.js";
import { trustedClientAddress } from "../transport/http/client-ip.js";
import { registerRateLimit } from "../transport/http/rate-limit.js";
import { registerBearerScope } from "../transport/http/bearer-scope.js";
import { registerRunRepoGuard } from "../transport/http/run-repo-guard.js";
import {
  registerRepoAlias,
  type MirrorOwnerOf,
} from "../transport/http/repo-alias.js";
import { registerPersonAppClientGuard } from "../transport/http/person-request-context.js";
import { registerRepoGuard } from "../transport/http/repo-guard.js";
import { registerSharedTokenRepoAttribution } from "../transport/http/shared-token-repo-attribution.js";
import { registerOnboardedRepoGuard } from "../transport/http/onboarded-repo-guard.js";
import {
  repoIdentityRefused,
  repoOnboarded,
} from "../work/repo/repo-identity-refused.js";
import { createRepoAccess } from "../work/auth/repo-access.js";
import { personGithubEnv } from "../work/auth/person-github-env.js";
import { repoAccessPorts } from "../outbound/repo-access-ports.js";
import { deleteExpiredHandoffs } from "../work/auth/login-handoffs.js";
import { deleteExpiredSessionTokens } from "../work/auth/user-session-tokens.js";
import { runRepoOf } from "../work/auth/run-repo.js";
import { useRunStarts } from "@re-cinq/lore-shared/floor/floor-client.js";
import { PgRunStartStore } from "@re-cinq/lore-shared/floor/run-starts-pg.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { zodFailAction } from "../transport/http/zod-validate.js";
import {
  generateOpenApi,
  summarizeCoverage,
} from "../transport/openapi/build-document.js";
import { MAX_JSON_BODY_BYTES } from "@re-cinq/lore-shared/http/body-limits.js";
import { logRequestErrors } from "@re-cinq/lore-shared/http/server-boot.js";
import { checkAppAtStartup } from "./app-startup-checks.js";
import { newAppHealthStore } from "../transport/routes/github-installations/app-health.js";
import {
  registerPlanning,
  type RegisteredPlanning,
} from "./register-planning.js";
import {
  closeCollabSession,
  type CollabConnections,
} from "../work/plans/collab-sessions.js";
import { onSessionEnded } from "../work/auth/session-ended.js";
import { listenForSessionEnds } from "../work/auth/session-ended-listener.js";
import {
  mountLiveSocket,
  type LiveSocketLimits,
} from "../work/assembly-line-station/live-socket.js";
import {
  planRunChannelDepsFromPool,
  runChannelDepsFromPool,
  runsChannelDepsFromPool,
} from "../work/assembly-line-station/station-wiring.js";

// `traceHttp` is the metric half the span does not carry — lore-api recorded it per request before the tracing plugin was shared, and still does.
const TRACING = { tracerName: "lore.api.http", observe: traceHttp };

/** `planFloor` stands in for the deployment's floor under the plan routes; a test hands in a recorded one, and `mirrorOwnerOf` the lookup of the repository a public mirror stands for; with the default, no repository has a mirror. */
export function buildServer(
  getPool: () => Pool | null,
  port = 0,
  planFloor?: PlanVerbSeams["floorDeps"],
  mirrorOwnerOf: MirrorOwnerOf = async () => null,
): Hapi.Server {
  const server = newServer(port);

  registerRunStarts(getPool);
  logRequestErrors(server);
  registerRequestTracing(server, TRACING);
  registerRateLimit(server);
  registerBearerScope(server, getPool);
  registerRepoAlias(server, mirrorOwnerOf);
  registerRepoGuards(server, getPool);

  const routes = registerRoutes(server, getPool, planFloor);

  registerAppStartupCheck(server);
  registerSharedTokenWindow(server, getPool);
  reportOpenApiCoverage(routes);

  return server;
}

const HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000;

/** FR-126: before the first request a stale window starts again; while running, the heartbeat is taken every five minutes. */
function registerSharedTokenWindow(
  server: Hapi.Server,
  getPool: () => Pool | null,
): void {
  let timer: NodeJS.Timeout | undefined;

  server.ext("onPreStart", async () => {
    const pool = getPool();

    if (pool && (await sharedTokenWindowStarted(pool))) {
      timer = heartbeatTimer(pool);
    }
  });
  server.ext("onPreStop", () => clearInterval(timer));
}

async function sharedTokenWindowStarted(pool: Pool): Promise<boolean> {
  try {
    await startSharedTokenWindow(pool, new Date());

    return true;
  } catch (error) {
    console.warn("[shared-token] window start failed", error);

    return false;
  }
}

function heartbeatTimer(pool: Pool): NodeJS.Timeout {
  const timer = setInterval(() => {
    beatSharedTokenWindow(pool, new Date()).catch((error: unknown) =>
      console.warn("[shared-token] heartbeat failed", error),
    );
  }, HEARTBEAT_INTERVAL_MS);

  timer.unref();

  return timer;
}

/** Every run this server starts is recorded in the database it serves from (FR-215). */
function registerRunStarts(getPool: () => Pool | null): void {
  useRunStarts(
    new PgRunStartStore({
      query: ((...args: Parameters<Pool["query"]>) =>
        (getPool() as Pool).query(...args)) as Pool["query"],
    }),
  );
}

/** Surface OpenAPI coverage at boot (FR7, drift-guard test enforces via CI). */
function reportOpenApiCoverage(
  routes: ReturnType<typeof registerRoutes>,
): void {
  if (!process.env.VITEST) {
    logOpenApiCoverage(routes);
  }
}

/** FR-065, FR-208: probe the App after start; findings are warnings, never a refusal. */
function registerAppStartupCheck(server: Hapi.Server): void {
  const store = newAppHealthStore();

  server.app.appHealth = store;
  server.ext("onPostStart", () => {
    checkAppAtStartup()
      .then((findings) => {
        store.findings = findings;
      })
      .catch((error: unknown) =>
        console.warn("[github-app] startup check failed", error),
      );
  });
}

function registerRepoGuards(server: Hapi.Server, getPool: () => Pool | null) {
  registerRepoGuard(
    server,
    personRepoAccess(getPool),
    repoIdentityRefused(getPool),
  );
  registerOnboardedRepoGuard(server, repoOnboarded(getPool));
  registerSharedTokenRepoAttribution(server, getPool);
  registerRunRepoGuard(server, (runId) => runRepoOf(poolOf(getPool), runId));
}

/** The guard asks GitHub with the person's own Step 3 token (FR-009). */
function personRepoAccess(getPool: () => Pool | null) {
  return createRepoAccess(
    repoAccessPorts(getPool, process.env, (pool, tokenHash) =>
      personGithubEnv(pool, { person: true, tokenHash }),
    ),
  );
}

function poolOf(getPool: () => Pool | null): Pool {
  const pool = getPool();

  enforceTrue(pool !== null, Error, "database unavailable");

  return pool;
}

function newServer(port: number): Hapi.Server {
  return Hapi.server({
    port,
    host: "0.0.0.0",
    routes: {
      // ADR-034: parse JSON regardless of Content-Type (preserve pre-hapi agnostic behavior).
      payload: { maxBytes: MAX_JSON_BODY_BYTES, override: "application/json" },
      // Zod schemas fail through zodFailAction, shaping every 400 as { error }.
      validate: { failAction: zodFailAction },
    },
  });
}

/** Plans register first: the plan routes run on what that registration hands back, and the live socket tunnels to its collaboration server (ADR-048). */
function registerRoutes(
  server: Hapi.Server,
  getPool: () => Pool | null,
  planFloor: PlanVerbSeams["floorDeps"],
): ServerRoute[] {
  registerPersonAppClientGuard(server);
  const { collab, plans } = registerPlanning(server, getPool, planFloor);
  const routes = routeList(getPool, plans);

  registerHandoffCleanup(server, getPool);
  registerMarkRunTokens(server, getPool);
  server.route(routes);
  registerLiveSocket(server, getPool, collab);

  return routes;
}

const HANDOFF_CLEANUP_INTERVAL_MS = 60_000;

/** FR-433: once a minute, expired login handoff rows go, whether or not anyone signs in. */
function registerHandoffCleanup(
  server: Hapi.Server,
  getPool: () => Pool | null,
): void {
  const timer = setInterval(() => {
    const pool = getPool();

    if (pool) {
      deleteExpiredHandoffs(pool).catch((error: unknown) =>
        console.warn("[login-handoffs] cleanup failed", error),
      );
      deleteExpiredSessionTokens(pool).catch((error: unknown) =>
        console.warn("[session-tokens] cleanup failed", error),
      );
    }
  }, HANDOFF_CLEANUP_INTERVAL_MS);

  timer.unref();
  server.ext("onPreStop", () => clearInterval(timer));
}

/** FR-455: once a minute, tokens of runs that ended, were cancelled or are unknown to the floor are marked. */
function registerMarkRunTokens(
  server: Hapi.Server,
  getPool: () => Pool | null,
): void {
  const stopMark = startMarkRunTokensWorker(
    () => (floorConfigured() ? getPool() : null),
    floorClient,
  );
  const stopRevoke = startRevokeRunTokensWorker(getPool);

  server.ext("onPreStop", () => stopMark());
  server.ext("onPreStop", () => stopRevoke());
}

const LIVE_SOCKET_LIMITS: LiveSocketLimits = {
  addressOf: (request) =>
    trustedClientAddress(
      request.socket.remoteAddress,
      request.headers["x-forwarded-for"],
    ),
  allowUpgrade: (address) => rateLimit("ws", address),
  allowOpen: (connection) => rateLimit("wsOpen", connection),
};

function registerLiveSocket(
  server: Hapi.Server,
  getPool: () => Pool | null,
  collab: RegisteredPlanning["collab"],
): void {
  const run = runChannelDepsFromPool(getPool);
  const liveSocket = mountLiveSocket(server.listener, {
    run,
    runs: runsChannelDepsFromPool(getPool),
    planRun: planRunChannelDepsFromPool(getPool, run),
    collab,
    person: async (token) =>
      (await resolvePrincipal(getPool(), token))?.user ?? null,
    inject: (options) => server.inject(options),
    limits: LIVE_SOCKET_LIMITS,
  });

  closeOnSessionEnd(server, liveSocket, collab);
  checkCollabSessions(getPool, collab);
}

/** FR-305: an open plan collaboration connection asks again whether its session is open at the first frame after five minutes. */
function checkCollabSessions(
  getPool: () => Pool | null,
  collab: RegisteredPlanning["collab"],
): void {
  const extension = collabLivenessExtension(async (sessionId) => {
    const { rows } = await poolOf(getPool).query(
      `SELECT 1 FROM pipeline.api_tokens WHERE id::text = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
      [sessionId],
    );

    return rows.length > 0;
  });
  const { configuration } = collab as unknown as {
    configuration: { extensions: unknown[] };
  };

  configuration.extensions.push(extension);
}

/** FR-279: a session that ends closes the live sockets opened with it. */
function closeOnSessionEnd(
  server: Hapi.Server,
  liveSocket: ReturnType<typeof mountLiveSocket>,
  collab: RegisteredPlanning["collab"],
): void {
  const unsubscribe = onSessionEnded((id) => {
    liveSocket.closeSession(id);
    closeCollabSession(collab as unknown as CollabConnections, id);
  });
  const stopListening = listenForSessionEnds();

  server.ext("onPreStop", () => {
    unsubscribe();
    stopListening();
    liveSocket.close();
  });
}

function logOpenApiCoverage(routes: ServerRoute[]): void {
  const { coverage } = generateOpenApi(routes);

  console.log(summarizeCoverage(coverage));

  if (coverage.uncovered.length) {
    console.warn(
      `[openapi] WARNING uncovered write routes: ${coverage.uncovered.join(", ")}`,
    );
  }
}
