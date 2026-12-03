// The slice of the floor's client that starting, reading and cancelling runs, running a station again by hand, storing the files a run is started with, and summing what runs cost, needs.
import type { FloorClient } from "@re-cinq/floor-client";

export type RunsPort = {
  lines: Pick<FloorClient["lines"], "start" | "version">;
  runs: Pick<FloorClient["runs"], "list" | "get" | "cancel">;
  stationRuns: Pick<FloorClient["stationRuns"], "list">;
  events: Pick<FloorClient["events"], "post" | "get">;
  blobs: Pick<FloorClient["blobs"], "put">;
  costs: Pick<FloorClient["costs"], "summary">;
};
