import { z } from "zod";

/** The `pack.sync` value of `lore.settings` (specs/client-packs): what the last sync of the client's pack repo did. JSON storage, so keys stay snake_case. A failed sync keeps the last good commit, counts and lists and adds `error`. */
export const PackSyncStateSchema = z.object({
  repo: z.string(),
  ref: z.string().nullable(),
  commit: z.string().nullable(),
  applied_at: z.string().nullable(),
  agent_count: z.number().int().min(0),
  line_count: z.number().int().min(0),
  extra_count: z.number().int().min(0),
  refused_files: z.array(z.object({ path: z.string(), reason: z.string() })),
  /** The agents the pack set, shipped or new: the org defaults the web UI holds read-only. */
  agents: z.array(z.string()),
  /** The pack file that names each agent in `agents`; a value stored before the repository tab has none. */
  agent_files: z
    .array(z.object({ name: z.string(), path: z.string() }))
    .default([]),
  /** The pipelines the pack added. */
  pipelines: z.array(z.string()),
  /** The catalogue skills the pack set, replaced or new. A value stored before skills existed has none. */
  skill_count: z.number().int().min(0).default(0),
  skills: z.array(z.string()).default([]),
  error: z.string().nullable(),
  error_at: z.string().nullable(),
});

export type PackSyncState = z.infer<typeof PackSyncStateSchema>;

export const PACK_SYNC_KEY = "pack.sync";

const PackSyncFailedSchema = z.object({
  status: z.literal("failed"),
  error: z.string(),
});

const PackSyncLeaseHeldSchema = z.object({ skipped: z.literal("lease held") });

/** What `POST /api/pack/sync` answers: the apply it ran, or that another replica holds the lease. */
export const PackSyncResultSchema = z.union([
  z.object({ status: z.literal("unconfigured") }),
  z.object({
    status: z.literal("applied"),
    commit: z.string(),
    changed: z.array(z.string()),
  }),
  PackSyncFailedSchema,
  PackSyncLeaseHeldSchema,
]);

export type PackSyncResultBody = z.infer<typeof PackSyncResultSchema>;

/** What `POST /api/repos/{owner}/{repo}/pack/sync` answers: the apply of the repository's own `.lore/` folder, an unchanged head, or that another replica holds the lease. */
export const RepoPackSyncResultSchema = z.union([
  z.object({ status: z.literal("unchanged"), commit: z.string() }),
  z.object({
    status: z.literal("applied"),
    commit: z.string(),
    changed: z.array(z.string()),
    refused: z.array(z.object({ path: z.string(), reason: z.string() })),
  }),
  PackSyncFailedSchema,
  PackSyncLeaseHeldSchema,
]);

export type RepoPackSyncResult = z.infer<typeof RepoPackSyncResultSchema>;
