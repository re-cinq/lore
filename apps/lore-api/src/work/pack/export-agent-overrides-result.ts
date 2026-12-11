import { z } from "zod";

export const ExportedRepoSchema = z.object({
  repo: z.string(),
  files: z.array(z.object({ path: z.string(), content: z.string() })),
  pull_url: z.string().nullable(),
  skipped: z
    .enum(["already_exported", "not_onboarded", "nothing_to_export"])
    .nullable(),
  error: z.string().nullable(),
});

export const ExportAgentOverridesResultSchema = z.object({
  dry_run: z.boolean(),
  repos: z.array(ExportedRepoSchema),
});

export type ExportedRepo = z.infer<typeof ExportedRepoSchema>;
export type ExportAgentOverridesResult = z.infer<
  typeof ExportAgentOverridesResultSchema
>;
