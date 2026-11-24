import { requireTestDatabase } from "@re-cinq/lore-shared/lib/test-database.js";

/** Runs once before any integration file opens a pool: those files write to and DELETE from the database LORE_DB_* names, so the run stops unless the environment opted in to a test database. */
export default function refuseWithoutTestDatabase(): void {
  requireTestDatabase(process.env, "LORE_DB_NAME");
}
