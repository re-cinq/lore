import { z } from "zod";
import type { ColumnMap } from "../../lib/row.js";

/** `lore.repo_pack_syncs` — one row per repository: the last sync of its `.lore/` pack (specs/repo-packs FR-RP-09). */
export const RepoPackSyncSchema = z.object({
  repo: z.string(),
  /** The default branch commit the sync last applied; null before the first good sync. */
  commit: z.string().nullable(),
  /** What the layers below were when it was applied: Lore's build and the organisation pack's commit. */
  belowVersion: z.string().nullable(),
  appliedAt: z.date().nullable(),
  agents: z.array(
    z.object({
      name: z.string(),
      source: z.enum(["override", "extension", "new"]),
      path: z.string().nullable().default(null),
    }),
  ),
  skills: z.array(z.string()),
  lines: z.array(z.string()),
  refusedFiles: z.array(z.object({ path: z.string(), reason: z.string() })),
  error: z.string().nullable(),
  errorAt: z.date().nullable(),
});

export type RepoPackSync = z.infer<typeof RepoPackSyncSchema>;

export const REPO_PACK_SYNC_COLUMNS = {
  repo: "repo",
  commit: "commit_sha",
  belowVersion: "below_version",
  appliedAt: "applied_at",
  agents: "agents",
  skills: "skills",
  lines: "lines",
  refusedFiles: "refused_files",
  error: "error",
  errorAt: "error_at",
} as const satisfies ColumnMap<RepoPackSync>;

export const REPO_PACK_SYNC_TABLE = "lore.repo_pack_syncs";
