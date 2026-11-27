import { recordStaticAuthUseMetric } from "@re-cinq/lore-shared/otel/metrics.js";
import type { IncomingHttpHeaders } from "node:http";

const RUN_ID_HEADER = "x-lore-run-id";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The run a pod names with X-Lore-Run-Id: only a UUID counts; anything else, or no header, is "none". */
export function runNamedBy(headers: IncomingHttpHeaders): string {
  const value = headers[RUN_ID_HEADER];

  return typeof value === "string" && UUID.test(value) ? value : "none";
}

/** Records one static-token use on stdout and the counter. A failure of either never reaches the request. */
export function recordStaticAuthUse(run: string): void {
  attempt(() => console.log(`[lore] static lore-mcp-auth use run=${run}`));
  attempt(() => recordStaticAuthUseMetric(run === "none" ? "none" : "named"));
}

function attempt(record: () => void): void {
  try {
    record();
  } catch {
    // A failed record must not refuse the request.
  }
}
