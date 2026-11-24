import type { Pool } from "pg";
import {
  scaleToZero,
  waitForZeroPods,
  type UpgradeCleanupInput,
} from "./upgrade-cleanup.js";

export type RollbackCleanupInput = UpgradeCleanupInput;

// Any failure before the wait ends leaves all database rows untouched.
export async function runRollbackCleanup(
  input: RollbackCleanupInput,
): Promise<void> {
  const doFetch = input.fetch ?? fetch;

  await scaleToZero(doFetch, input);
  await waitForZeroPods(doFetch, input);
  await clearPostUpgradeState(input.pool);
}

async function clearPostUpgradeState(pool: Pool): Promise<void> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query(
      "UPDATE pipeline.api_tokens SET revoked_at = now() WHERE revoked_at IS NULL AND kind = 'user'",
    );
    await client.query(
      "UPDATE pipeline.api_tokens SET revoked_at = now() WHERE revoked_at IS NULL AND release_kind IS NOT NULL",
    );
    await client.query("DELETE FROM pipeline.user_session_tokens");
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
