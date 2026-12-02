// The slice of the floor's client that starting, reading and cancelling runs, and running a station again by hand, needs.
import type { FloorClient } from "@re-cinq/floor-client";

export type RunsPort = {
  lines: Pick<FloorClient["lines"], "start" | "version">;
  runs: Pick<FloorClient["runs"], "list" | "get" | "cancel">;
  stationRuns: Pick<FloorClient["stationRuns"], "list">;
  events: Pick<FloorClient["events"], "post" | "get">;
};
