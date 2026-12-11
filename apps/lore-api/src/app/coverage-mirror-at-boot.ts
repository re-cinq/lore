// Starts the worker that mirrors the parts of test reports lore-api owes Utopia, and stops it before the server does.

import type Hapi from "@hapi/hapi";
import type { Pool } from "pg";
import { utopiaConfigured } from "@re-cinq/lore-shared/utopia/utopia-client.js";
import { startCoverageMirrorWorker } from "../work/utopia/test-coverage/coverage-mirror-worker.js";
import { owedSweepOf } from "../work/utopia/utopia-backfill.js";
import { defaultDeps } from "../transport/routes/ingest/ingest-delta-deps.js";
import {
  mirrorOwedPart,
  withdrawOwedPart,
} from "../transport/routes/ingest/ingest-report-mirror.js";
import { mirrorThenProbe } from "../work/utopia/lag-probe/probe-after-part.js";

/** The worker runs only while Utopia is configured and a database is there. */
export function registerCoverageMirror(
  server: Hapi.Server,
  getPool: () => Pool | null,
): void {
  const deps = defaultDeps();
  const stop = startCoverageMirrorWorker(
    () => (utopiaConfigured() ? getPool() : null),
    {
      mirror: (part, fence) =>
        mirrorThenProbe(getPool(), part, () =>
          mirrorOwedPart(deps, part, fence),
        ),
      paySweep: (repo) => paySweepOf(getPool(), repo),
      withdraw: (part) => withdrawOf(getPool(), part),
      now: () => Date.now(),
    },
  );

  server.ext("onPreStop", () => stop());
}

function paySweepOf(pool: Pool | null, repo: string): Promise<void> {
  return pool ? owedSweepOf(pool, repo)() : Promise.resolve();
}

function withdrawOf(
  pool: Pool | null,
  part: Parameters<typeof withdrawOwedPart>[1],
): Promise<void> {
  return pool ? withdrawOwedPart(pool, part) : Promise.resolve();
}
