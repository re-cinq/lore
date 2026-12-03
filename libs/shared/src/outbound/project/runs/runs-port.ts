// The slice of the floor's client that starting, reading and cancelling runs, running a station again by hand, and storing the files a run is started with, needs.
import type { FloorClient } from "@re-cinq/floor-client";

export type RunsPort = {
  lines: Pick<FloorClient["lines"], "start" | "version">;
  runs: Pick<FloorClient["runs"], "list" | "get" | "cancel">;
  stationRuns: Pick<FloorClient["stationRuns"], "list">;
  events: Pick<FloorClient["events"], "post" | "get">;
  blobs: Pick<FloorClient["blobs"], "put">;
};
