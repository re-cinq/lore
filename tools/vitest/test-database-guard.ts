import { createRequire } from "node:module";
import { refuseConnectionsWithoutTestDatabase } from "../../libs/shared/src/lib/test-database.js";

/** Vitest setup file every Node workspace loads: wraps the pg Client that test code gets from Node (not a vi.mock), so no test connects to Postgres unless the environment opted in to a test database (libs/shared/src/lib/test-database.ts). */
refuseConnectionsWithoutTestDatabase(
  createRequire(import.meta.url)("pg").Client,
);
