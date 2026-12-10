// The floor routes a station service that is not Lore's reads and answers through (ADR-056), on the live floor: the run list, a node's visits, a blob's bytes and a visit's answer. The bag is with the run-history routes.
import type { ServerRoute } from "@hapi/hapi";
import type { Pool } from "pg";
import { repoOnboarded } from "../../../work/repo/repo-identity-refused.js";
import { floorRunPages, floorRunsRoute } from "./floor-runs.js";
import { floorRunBlobBytes, runBlobBytesRoute } from "./run-blob-bytes.js";
import { floorRunVisits, runVisitsRoute } from "./run-visits.js";
import { floorVisitAnswer, visitAnswerRoute } from "./visit-answer.js";

export function stationServiceFloorRoutes(
  getPool: () => Pool | null,
): ServerRoute[] {
  return [
    floorRunsRoute(floorRunPages, repoOnboarded(getPool)),
    runVisitsRoute(floorRunVisits),
    runBlobBytesRoute(floorRunBlobBytes),
    visitAnswerRoute(floorVisitAnswer),
  ];
}
