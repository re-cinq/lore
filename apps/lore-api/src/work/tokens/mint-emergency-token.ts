#!/usr/bin/env node
// Mints a short-lived admin token from inside the cluster for an operator; it names the operator and always expires (FR-123, FR-127, FR-128, FR-378, FR-195).

import type { PgPool } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { dbConfigFromEnv } from "@re-cinq/lore-shared/db/pg-pool.js";
import pg from "pg";
import { mintApiToken, type MintedToken } from "./mint-token.js";

/** The lifetime of an emergency token minted with none named (FR-378). */
export const DEFAULT_LIFETIME_HOURS = 4;

const HOUR_MS = 60 * 60 * 1000;

export interface EmergencyTokenInput {
  operator: string;
  /** Omit for the default; null, zero or negative is refused (FR-195). */
  lifetimeHours?: number | null;
  now?: Date;
}

export async function mintEmergencyToken(
  pool: PgPool,
  input: EmergencyTokenInput,
): Promise<MintedToken> {
  const operator = input.operator.trim();
  const lifetimeHours = lifetimeOf(input);
  const now = input.now ?? new Date();

  enforceTrue(
    operator !== "",
    Error,
    "an emergency token must name the operator minting it",
  );

  return mintApiToken(pool, {
    name: `emergency-${operator}`,
    scopes: ["admin"],
    createdBy: operator,
    expiresAt: new Date(now.getTime() + lifetimeHours * HOUR_MS),
  });
}

// The lifetime named, or the default when none is; a lifetime that gives no expiry is refused (FR-195).
function lifetimeOf(input: EmergencyTokenInput): number {
  const hours =
    input.lifetimeHours === undefined
      ? DEFAULT_LIFETIME_HOURS
      : input.lifetimeHours;

  enforceTrue(
    hours !== null && Number.isFinite(hours) && hours > 0,
    Error,
    "an emergency token must carry an expiry",
  );

  return hours;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const flag = (name: string): string | undefined => {
    const idx = args.indexOf(name);

    return idx >= 0 ? args[idx + 1] : undefined;
  };
  const hours = flag("--hours");
  const pool = new pg.Pool(dbConfigFromEnv());

  try {
    const minted = await mintEmergencyToken(pool as unknown as PgPool, {
      operator: flag("--operator") ?? "",
      lifetimeHours: hours === undefined ? undefined : Number(hours),
    });

    console.log(minted.token);
  } finally {
    await pool.end();
  }
}

if (process.argv[1]?.endsWith("mint-emergency-token.js")) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
