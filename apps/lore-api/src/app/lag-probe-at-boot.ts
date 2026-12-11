// Reads the waiting graph read lag probes back while lore-api runs, and reports their age on every scrape (re-cinq/lore-security#2957).

import type Hapi from "@hapi/hapi";
import type { Pool } from "pg";
import { observePendingLagProbes } from "@re-cinq/lore-shared/otel/trace-metrics.js";
import {
  lagProbePass,
  pendingLagProbes,
  type LagProbeSeams,
} from "../work/utopia/lag-probe/lag-probe.js";
import { lagProbeSeams } from "../work/utopia/lag-probe/lag-probe-deps.js";

/** How often the waiting probes are read back: the lag is measured to this grain. */
export const LAG_PROBE_INTERVAL_MS = 15_000;

/** Reads the waiting probes back every {@link LAG_PROBE_INTERVAL_MS}, never two passes at once, and reports their age on every scrape; nothing is read where the probe is off or no database is there. */
export function registerLagProbe(
  server: Hapi.Server,
  pool: () => Pool | null,
): void {
  const seams = () => {
    const held = pool();

    return held ? lagProbeSeams(held) : null;
  };
  const timer = setInterval(singleFlightPass(seams), LAG_PROBE_INTERVAL_MS);

  timer.unref();
  observePendingLagProbes(async () => {
    const held = seams();

    return held ? pendingLagProbes(held) : [];
  });
  server.ext("onPreStop", () => clearInterval(timer));
}

function singleFlightPass(seams: () => LagProbeSeams | null): () => void {
  let running = false;

  return () => {
    const held = seams();

    if (!held || running) {
      return;
    }
    running = true;
    void lagProbePass(held)
      .catch((failure: unknown) =>
        console.warn(`[utopia-lag-probe] pass failed: ${String(failure)}`),
      )
      .finally(() => {
        running = false;
      });
  };
}
