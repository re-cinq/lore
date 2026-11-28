// The stations' start check: the environment a process needs before it opens the pool, decided from plain values so a test can pass any env.

import { floorConfigured } from "@re-cinq/lore-shared/floor/floor-client.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

export const API_URL_REQUIRED_REASON =
  "the planning stations require LORE_API_URL to write to a plan";

type BootEnv = Record<string, string | undefined>;

/** Refuses a floor-configured start without LORE_API_URL: the planning stations would otherwise fail on their first visit. */
export function enforceBootEnv(env: BootEnv = process.env): void {
  enforceTrue(
    !floorConfigured(env) || Boolean(env.LORE_API_URL),
    Error,
    API_URL_REQUIRED_REASON,
  );
}
