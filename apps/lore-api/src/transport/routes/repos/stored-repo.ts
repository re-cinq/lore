// What a settings patch is compared with: the repository's row as it is stored.

import type { Pool } from "pg";
import { apiError } from "@re-cinq/lore-shared/http/api-error.js";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";

export interface StoredRepo {
  team: string | null;
  base_image: string | null;
  settings: Record<string, unknown> | null;
}

/** The stored team, base image and settings of a repo, refusing when the repo was never onboarded. */
export async function loadRepoRow(
  pool: Pool,
  repo: string,
): Promise<StoredRepo> {
  const { rows } = await pool.query<StoredRepo>(
    `SELECT team, settings->'base_image' AS base_image, settings FROM lore.repos WHERE full_name = $1`,
    [repo],
  );

  enforceTrue(rows.length !== 0, apiError(404), "Repo not found");

  return {
    team: rows[0].team,
    base_image: rows[0].base_image ?? null,
    settings: rows[0].settings ?? null,
  };
}
