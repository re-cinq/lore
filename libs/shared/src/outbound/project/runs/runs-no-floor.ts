// The runs port of a process given no floor: runs live only there, so every start and read is refused 503 with what to set.
import { apiError } from "../../../lib/api-error.js";
import type { RunsPort } from "./runs-port.js";

export const NO_FLOOR_RUNS_DETAIL =
  "Runs live on the floor, and this deployment has none: " +
  "set FLOOR_API_URL and FLOOR_SERVICE_TOKEN to start or read them.";

async function refuse(): Promise<never> {
  throw apiError(503)(NO_FLOOR_RUNS_DETAIL);
}

export const noFloorRuns: RunsPort = {
  lines: { start: refuse, version: refuse },
  runs: { list: refuse, get: refuse, cancel: refuse },
  stationRuns: { list: refuse },
  events: { post: refuse, get: refuse },
  blobs: { put: refuse },
  costs: { summary: refuse },
};
