import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

const TEN_SECONDS = "SET LOCAL lock_timeout = '10s';";

/** The migration as written, giving up on its lock after 200 ms where the file says 10 seconds: a test proves that it gives up, not how long ten seconds are. Throws when the file no longer sets the 10 seconds. */
export function withShortLockTimeout(migration: string): string {
  enforceTrue(
    migration.includes(TEN_SECONDS),
    Error,
    `the migration no longer holds ${TEN_SECONDS}`,
  );

  return migration.replace(TEN_SECONDS, "SET LOCAL lock_timeout = '200ms';");
}
