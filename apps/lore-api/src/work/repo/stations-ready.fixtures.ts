import { WRITE_LEVEL_ONBOARDING } from "@re-cinq/lore-shared/models/service-version.js";

/** The row of a stations service that runs a build with #4341, as a fake pool answers the read a first onboarding makes of `lore.service_versions`; null for any other statement. */
export function upgradedStations(
  sql: string,
): { rows: Array<Record<string, unknown>>; rowCount: number } | null {
  return sql.includes("lore.service_versions")
    ? { rows: [{ packages: { [WRITE_LEVEL_ONBOARDING]: "yes" } }], rowCount: 1 }
    : null;
}
