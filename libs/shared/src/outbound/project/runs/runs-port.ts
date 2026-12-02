// The slice of the floor's client that starting, reading and cancelling runs needs.
import type { FloorClient } from "@re-cinq/floor-client";

export type RunsPort = {
  lines: Pick<FloorClient["lines"], "start">;
  runs: Pick<FloorClient["runs"], "list" | "get" | "cancel">;
};
