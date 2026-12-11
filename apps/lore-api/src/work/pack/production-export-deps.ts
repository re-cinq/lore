import type { Pool } from "pg";
import { projectOn } from "../../outbound/project-boot.js";
import {
  exportAgentOverrides,
  type ExportDeps,
} from "./export-agent-overrides.js";
import { floorAgentRows } from "./production-pack-deps.js";
import type { ExportAgentOverridesResult } from "./export-agent-overrides-result.js";

const SELECT_ONBOARDED_NAME = `SELECT full_name FROM lore.repos WHERE lower(full_name) = lower($1)`;

/** The floor to read the variants from, `lore.repos` to tell an onboarded repository, and the repository's own Project to write through. */
export function productionExportDeps(
  pool: Pool,
  env: NodeJS.ProcessEnv = process.env,
): ExportDeps {
  return {
    agents: () => floorAgentRows(env),
    onboardedName: async (repo) => {
      const { rows } = await pool.query<{ full_name: string }>(
        SELECT_ONBOARDED_NAME,
        [repo],
      );

      return rows.at(0)?.full_name ?? null;
    },
    targetFor: (repo) => projectOn(pool, repo),
  };
}

export function exportProductionAgentOverrides(
  pool: Pool,
  options: { dryRun: boolean },
): Promise<ExportAgentOverridesResult> {
  return exportAgentOverrides(productionExportDeps(pool), options);
}
