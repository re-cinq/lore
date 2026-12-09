import { z } from "zod";
import type { ColumnMap } from "../../lib/row.js";

/** `lore.service_versions` — the build a Lore service runs, one row per service, rewritten every time it starts. `packages` maps a bundled package's name to its version. */

export const SERVICE_VERSION_TABLE = "lore.service_versions";

/** What a stations build that has #4341 records beside its packages: it checks who started an onboarding before it writes as the App, sets a first onboarding's webhook, writes the two audit rows and stops a run whose CI cannot reach Lore. lore-api queues a first onboarding only while the stations' row carries it. */
export const WRITE_LEVEL_ONBOARDING = "capability:write-level-onboarding";

export const ServiceVersionSchema = z.object({
  service: z.string(),
  build: z.string(),
  packages: z.record(z.string(), z.string()),
  startedAt: z.date(),
});

export type ServiceVersion = z.infer<typeof ServiceVersionSchema>;

export const SERVICE_VERSION_COLUMNS = {
  service: "service",
  build: "build",
  packages: "packages",
  startedAt: "started_at",
} as const satisfies ColumnMap<ServiceVersion>;
