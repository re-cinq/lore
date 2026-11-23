import type { Pool } from "pg";
import type { UtopiaEnv } from "@re-cinq/lore-shared/utopia/utopia-client.js";
import { warnAboutUnrestrictedBases } from "../work/utopia/setup/base-visibility.js";

/** Never rejects, so lore-api starts it without awaiting it: a slow or absent Utopia never holds the start (specs/utopia-graph-mirror FR5.9). */
export function checkUtopiaBasesAtBoot(
  pool: Pool,
  env: UtopiaEnv = process.env,
): Promise<void> {
  return warnAboutUnrestrictedBases(pool, env);
}
