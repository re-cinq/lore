// The gate of a first onboarding during an upgrade (#4341): lore-api lets a person with `write` queue it only because the stations then check the run's starter, set the webhook as the App, write the audit rows and stop a run whose CI cannot reach Lore. A stations build from before that does none of it, so lore-api queues a first onboarding only while the stations' row in `lore.service_versions`, which the stations rewrite at every start, says their build does.

import type { PoolClient } from "pg";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import {
  SERVICE_VERSION_TABLE,
  WRITE_LEVEL_ONBOARDING,
} from "@re-cinq/lore-shared/models/service-version.js";

/** Refuses with 503, before anything is written, a first onboarding while the stations have reported no build or one without the capability. The row is the last stations pod that started: it does not show a pod of the earlier build that is still draining. */
export async function enforceStationsEnrolFirst(
  client: Pick<PoolClient, "query">,
  fullName: string,
): Promise<void> {
  const { rows } = await client.query<{ packages: Record<string, string> }>(
    `SELECT packages FROM ${SERVICE_VERSION_TABLE} WHERE service = $1`,
    ["stations"],
  );
  const reported = rows.flatMap((row) => Object.keys(row.packages));

  enforceTrue(
    reported.includes(WRITE_LEVEL_ONBOARDING),
    apiError(503),
    `an upgrade of Lore is in progress: the stations service has not reported a build that checks who started an onboarding, so ${fullName}'s first onboarding was not queued; try again in a few minutes`,
  );
}
