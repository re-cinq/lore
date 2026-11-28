import "@re-cinq/lore-shared/http/hapi-params.js";
// The stations service's hapi server: one route to run a station by name, plus the health probe. buildServer doesn't listen (tests use inject()); process lifecycle belongs solely to index.ts.

import Hapi from "@hapi/hapi";
import {
  logRequestErrors,
  startHapiServer,
} from "@re-cinq/lore-shared/http/server-boot.js";
import { stationsRoute } from "./routes/stations.js";
import {
  healthRoute,
  type ReadinessProbe,
} from "@re-cinq/lore-shared/http/health-route.js";
import { isDbAvailable as poolIsDbAvailable } from "@re-cinq/lore-shared/db/pg-pool.js";
import { API_URL_REQUIRED_REASON } from "../outbound/boot-env.js";
import { serviceStations } from "../events/runner/service-stations.js";
import { stationHost } from "../events/runner/station-host.js";
import { withMirrorDropStations } from "../events/mirror-drop.js";
import { settings } from "../outbound/queues.js";
import { registerRequestTracing } from "@re-cinq/lore-shared/http/tracing.js";
import { traceHttp } from "@re-cinq/lore-shared/otel/metrics.js";

export function buildServer(
  opts: { port?: number; isDbAvailable?: () => Promise<boolean> } = {},
): Hapi.Server {
  const server = Hapi.server({ port: opts.port ?? 0, host: "0.0.0.0" });

  logRequestErrors(server);
  registerRequestTracing(server, {
    tracerName: "lore.stations.http",
    observe: traceHttp,
  });

  server.route([
    stationsRoute({
      registry: stationRegistry,
      bearerToken: process.env.LORE_STATION_TOKEN,
    }),
    healthRoute(stationsProbe(opts.isDbAvailable ?? poolIsDbAvailable)),
  ]);

  return server;
}

export function startServer(port: number): Promise<() => Promise<void>> {
  const stations = [...serviceStations(stationHost()).keys()].join(", ");

  return startHapiServer(buildServer({ port }), {
    label: "stations",
    port,
    ready: `listening on :${port} — ${stations}`,
  });
}

function stationRegistry() {
  return withMirrorDropStations(serviceStations(stationHost()), (repo) =>
    settings().mirrorOwner(repo),
  );
}

function stationsProbe(isDbAvailable: () => Promise<boolean>): ReadinessProbe {
  return async () => {
    if (!(await isDbAvailable())) {
      return null;
    }

    const connected = { database: { connected: true } };

    return process.env.LORE_API_URL
      ? connected
      : { ...connected, status: "degraded", reason: API_URL_REQUIRED_REASON };
  };
}
