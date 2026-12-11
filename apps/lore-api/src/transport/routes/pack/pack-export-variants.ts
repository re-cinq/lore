import type { Pool } from "pg";
import type { ServerRoute } from "@hapi/hapi";
import { z } from "zod";
import { bearerScope } from "../../http/bearer-scope.js";
import { zodResponse } from "../../http/zod-response.js";
import { zodValidate } from "../../http/zod-validate.js";
import { withPool } from "../with-pool.js";
import { ExportAgentOverridesResultSchema } from "../../../work/pack/export-agent-overrides-result.js";
import type { ExportAgentOverridesResult } from "../../../work/pack/export-agent-overrides-result.js";
import { exportProductionAgentOverrides } from "../../../work/pack/production-export-deps.js";

export type AgentOverridesExport = (
  pool: Pool,
  options: { dryRun: boolean },
) => Promise<ExportAgentOverridesResult>;

const ExportBody = z.object({ dry_run: z.boolean().optional() });

const OPTIONS = zodResponse(
  {
    ...bearerScope("admin"),
    validate: { payload: zodValidate(ExportBody) },
  },
  ExportAgentOverridesResultSchema,
  {
    name: "ExportAgentOverrides",
    description:
      "What exporting every repository's agent overrides on the floor as a pull request of .lore/agents files did, per repository: its files, and the pull request opened, or why none was (already exported, not onboarded, nothing to export), or the error. A dry run, the default, opens nothing",
    errors: [400],
  },
);

/** POST /api/pack/export-variants — the one-time move of every repository's variants on the floor into pull requests of `.lore/agents/` files (specs/repo-packs FR-RP-32). */
export function packExportVariantsRoute(
  getPool: () => Pool | null,
  exportOverrides: AgentOverridesExport = exportProductionAgentOverrides,
): ServerRoute {
  return {
    method: "POST",
    path: "/api/pack/export-variants",
    options: OPTIONS,
    handler: withPool(getPool, async (pool, request, h) => {
      const { dry_run: dryRun = true } = request.payload as z.infer<
        typeof ExportBody
      >;

      return h.response(await exportOverrides(pool, { dryRun }));
    }),
  };
}
