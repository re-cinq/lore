import type { Pool } from "pg";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { ciAuthMode, type CiAuthMode } from "../work/ci-auth-mode.js";

/** lore-api does not start while a repository row records a CI auth mode other than the configured one; rows holding null, onboarded before this release, do not stop it (FR-485). */
export async function enforceCiAuthModeRows(
  pool: Pool,
  mode: CiAuthMode,
): Promise<void> {
  const { rows } = await pool.query<{ full_name: string }>(
    "SELECT full_name FROM lore.repos WHERE ci_auth_mode IS NOT NULL AND ci_auth_mode <> $1 ORDER BY full_name LIMIT 1",
    [mode],
  );

  enforceTrue(
    rows.length === 0,
    Error,
    `LORE_CI_IDENTITY_TOKENS is ${mode === "identity" ? "true" : "false"} but repository ${rows[0]?.full_name} was onboarded in the other CI auth mode`,
  );
}

/** The same refusal, with the configured mode read from the environment. */
export async function enforceCiAuthModeRowsFromEnv(
  pool: Pool,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  await enforceCiAuthModeRows(pool, ciAuthMode(env));
}
